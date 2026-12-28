import express from 'express';
import type { Request, ErrorRequestHandler } from 'express';
import type { z } from 'zod';
import { ApiError, createHttpApp, finishHttpApp } from '@rep/common';
import {
  serverStatusResponseSchema,
  credentialsSchema,
  resetPasswordSchema,
  resetTokenSchema,
  recoveryRequestSchema,
  emptyBodySchema,
  userSummarySchema,
  loginResponseSchema,
  meResponseSchema,
  networkSchema,
} from '@rep/contracts';
import type { MinecraftStatusPort } from '@rep/integrations';
import { CommitOutcomeUnknown, databaseErrorCode } from '@rep/database';
import { AuthService } from './service.js';
import { Limits, RateLimited, publicIpv4 } from './limits.js';

function body<T>(req: Request, schema: z.ZodType<T>): T {
  const result = schema.safeParse(req.body);
  if (!result.success) throw new ApiError(400, 'INVALID_BODY', 'Invalid request body.');
  return result.data;
}
const session = (req: Request) => req.get('x-rep-session');
const ip = (req: Request) => publicIpv4(req.get('x-rep-client-ip'));
const source = (req: Request) => ip(req) ?? 'unknown';
const minute = 60000;

export function createAuthBackend(options: {
  mount?: (app: import('express').Express) => void;
  release: string;
  frontendSecret: string;
  auth: AuthService;
  minecraft: MinecraftStatusPort;
  limits?: Limits;
}) {
  const { app, log, requireFrontend } = createHttpApp({
    service: 'backend',
    release: options.release,
    frontendSecret: options.frontendSecret,
  });
  const auth = options.auth;
  const limits = options.limits ?? new Limits();
  app.use(requireFrontend);
  app.use(express.json({ limit: '16kb', strict: true }));
  app.get('/server/status', async (_req, res) => {
    res.json(serverStatusResponseSchema.parse({ data: await options.minecraft.status() }));
  });
  app.post('/auth/signup', async (req, res) => {
    limits.take(`signup:${source(req)}`, 5, 60 * minute);
    const input = body(req, credentialsSchema);
    res
      .status(201)
      .json({ data: userSummarySchema.parse(await auth.signup(input.username, input.password)) });
  });
  app.post('/auth/login', async (req, res) => {
    limits.take(`login:${source(req)}`, 20, 15 * minute);
    const input = body(req, credentialsSchema);
    const refund = limits.take(
      `login-pair:${source(req)}:${input.username.toLowerCase()}`,
      5,
      15 * minute,
    );
    const result = await auth.login(input.username, input.password, ip(req));
    refund();
    res.json({ data: loginResponseSchema.parse(result) });
  });
  app.post('/auth/logout', async (req, res) => {
    body(req, emptyBodySchema);
    await auth.logout(session(req));
    res.status(204).end();
  });
  app.get('/me', async (req, res) => {
    res.json({ data: meResponseSchema.parse(await auth.me(session(req))) });
  });
  app.get('/me/network', async (req, res) => {
    res.json({ data: networkSchema.parse(await auth.network(session(req), ip(req))) });
  });
  app.post('/auth/recovery/minecraft', async (req, res) => {
    limits.take(`recovery:${source(req)}`, 10, 60 * minute);
    const input = body(req, recoveryRequestSchema);
    limits.take(`recovery-pair:${source(req)}:${input.username.toLowerCase()}`, 3, 60 * minute);
    await auth.recoverMinecraft(input.username);
    res.status(202).json({ data: { accepted: true } });
  });
  app.post('/auth/reset-token/check', async (req, res) => {
    limits.take(`token-check:${source(req)}`, 10, 15 * minute);
    res.json({ data: { valid: await auth.checkReset(body(req, resetTokenSchema).token) } });
  });
  app.post('/auth/reset-password', async (req, res) => {
    limits.take(`reset:${source(req)}`, 10, 15 * minute);
    const input = body(req, resetPasswordSchema);
    await auth.resetPassword(input.token, input.password);
    res.status(204).end();
  });
  options.mount?.(app);
  const mapErrors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (error instanceof ApiError) {
      if (error instanceof RateLimited) res.set('Retry-After', String(error.retryAfter));
      next(error);
      return;
    }
    if (error instanceof CommitOutcomeUnknown) {
      next(
        new ApiError(504, 'OUTCOME_UNKNOWN', 'Outcome uncertain. Inspect state before retrying.'),
      );
      return;
    }
    if (typeof error === 'object' && error !== null && 'type' in error) {
      if (error.type === 'entity.too.large') {
        next(new ApiError(413, 'BODY_TOO_LARGE', 'Request body too large.'));
        return;
      }
      if (error.type === 'entity.parse.failed') {
        next(new ApiError(400, 'INVALID_BODY', 'Invalid request body.'));
        return;
      }
      if (
        'status' in error &&
        typeof error.status === 'number' &&
        error.status >= 400 &&
        error.status < 500
      ) {
        next(new ApiError(400, 'INVALID_BODY', 'Invalid request body.'));
        return;
      }
    }
    log('error', {
      action: 'auth.failure',
      errorCode: databaseErrorCode(error),
      outcome: 'failure',
    });
    next(new ApiError(503, 'AUTH_UNAVAILABLE', 'Authentication temporarily unavailable.'));
  };
  app.use(mapErrors);
  finishHttpApp(app, log);
  return { app, log };
}
