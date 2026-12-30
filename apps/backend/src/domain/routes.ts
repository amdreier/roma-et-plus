import type { Express, Request } from 'express';
import type { z } from 'zod';
import { ApiError } from '@rep/common';
import {
  nationCreateSchema,
  nationUpdateSchema,
  leaderSchema,
  emptyBodySchema,
  nationListSchema,
  nationSchema,
  nationDetailSchema,
  domainIdSchema,
  discordChallengeSchema,
  minecraftChallengeSchema,
  resetTokenSchema,
  challengeResponseSchema,
  linkedAccountSchema,
  syncResponseSchema,
} from '@rep/contracts';
import { Limits, publicIpv4 } from '../auth/limits.js';
import type { DomainService } from './service.js';

function body<T>(req: Request, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ApiError(400, 'INVALID_BODY', 'Invalid request body.');
  return parsed.data;
}
function noBody(req: Request): void {
  if (req.body === undefined) {
    if (Number(req.get('content-length') ?? '0') > 0 || req.get('transfer-encoding') !== undefined)
      throw new ApiError(400, 'INVALID_BODY', 'Request body not permitted.');
    return;
  }
  body(req, emptyBodySchema);
}
function integer(raw: unknown, min: number, max: number): number {
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]*)$/.test(raw) || /[^0-9]/.test(raw))
    throw new ApiError(400, 'INVALID_PARAMETER', 'Invalid numeric parameter.');
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new ApiError(400, 'INVALID_PARAMETER', 'Invalid numeric parameter.');
  return n;
}
const nationId = (req: Request) => domainIdSchema.parse(integer(req.params.id, 1, 4294967295));
const uid = (req: Request) => domainIdSchema.parse(integer(req.params.uid, 1, 4294967295));
const session = (req: Request) => req.get('x-rep-session');
const source = (req: Request) => publicIpv4(req.get('x-rep-client-ip')) ?? 'unknown';

/** Mount after frontend service authentication and bounded JSON parsing, before error/404 middleware. */
export function mountDomainRoutes(app: Express, domain: DomainService, limits = new Limits()) {
  const challengeLimit = async (req: Request) => {
    limits.take(`identity-challenge:${source(req)}`, 10, 3600000);
    const id = await domain.actorId(session(req));
    limits.take(`identity-user:${id}`, 5, 3600000);
  };
  const confirmationLimit = async (req: Request) => {
    limits.take(`identity-confirm:${source(req)}`, 10, 900000);
    const id = await domain.actorId(session(req));
    limits.take(`identity-confirm-user:${id}`, 10, 900000);
  };
  app.get('/nations', async (req, res) => {
    if (Object.keys(req.query).some((k) => k !== 'page' && k !== 'limit'))
      throw new ApiError(400, 'INVALID_PARAMETER', 'Invalid query parameter.');
    const page = integer(req.query.page ?? '1', 1, 10000),
      limit = integer(req.query.limit ?? '20', 1, 50);
    res.json(nationListSchema.parse(await domain.list(page, limit, session(req))));
  });
  app.get('/nations/:id', async (req, res) => {
    res.json({ data: nationDetailSchema.parse(await domain.detail(nationId(req), session(req))) });
  });
  app.post('/nations', async (req, res) => {
    res.status(201).json({
      data: nationSchema.parse(await domain.create(session(req), body(req, nationCreateSchema))),
    });
  });
  app.patch('/nations/:id', async (req, res) => {
    res.json({
      data: nationSchema.parse(
        await domain.update(session(req), nationId(req), body(req, nationUpdateSchema)),
      ),
    });
  });
  app.delete('/nations/:id', async (req, res) => {
    noBody(req);
    await domain.remove(session(req), nationId(req));
    res.status(204).end();
  });
  app.post('/nations/:id/members', async (req, res) => {
    body(req, emptyBodySchema);
    res.json({ data: nationSchema.parse(await domain.join(session(req), nationId(req))) });
  });
  app.delete('/nations/:id/members/:uid', async (req, res) => {
    noBody(req);
    await domain.leave(session(req), nationId(req), uid(req));
    res.status(204).end();
  });
  app.put('/nations/:id/leader', async (req, res) => {
    res.json({
      data: nationSchema.parse(
        await domain.transfer(session(req), nationId(req), body(req, leaderSchema).userId),
      ),
    });
  });
  app.put('/nations/:id/requests/me', async (req, res) => {
    body(req, emptyBodySchema);
    res.json({ data: await domain.apply(session(req), nationId(req)) });
  });
  app.delete('/nations/:id/requests/:uid', async (req, res) => {
    noBody(req);
    await domain.reject(session(req), nationId(req), uid(req));
    res.status(204).end();
  });
  app.post('/nations/:id/requests/:uid/accept', async (req, res) => {
    body(req, emptyBodySchema);
    res.json({
      data: nationSchema.parse(await domain.accept(session(req), nationId(req), uid(req))),
    });
  });
  app.get('/me/sync', async (req, res) => {
    res.json({ data: syncResponseSchema.parse(await domain.sync(session(req))) });
  });
  app.post('/me/discord/challenge', async (req, res) => {
    await challengeLimit(req);
    res.status(201).json({
      data: challengeResponseSchema.parse(
        await domain.discordChallenge(
          session(req),
          body(req, discordChallengeSchema).discordUsername,
        ),
      ),
    });
  });
  app.post('/me/minecraft/challenge', async (req, res) => {
    await challengeLimit(req);
    res.status(202).json({
      data: await domain.minecraftChallenge(
        session(req),
        body(req, minecraftChallengeSchema).minecraftUsername,
      ),
    });
  });
  app.post('/me/minecraft/confirm', async (req, res) => {
    await confirmationLimit(req);
    res.json({
      data: linkedAccountSchema.parse(
        await domain.confirmMinecraft(session(req), body(req, resetTokenSchema).token),
      ),
    });
  });
  for (const kind of ['minecraft', 'discord'] as const) {
    app.delete(`/me/${kind}/challenge`, async (req, res) => {
      noBody(req);
      await domain.cancel(session(req), kind);
      res.status(204).end();
    });
    app.delete(`/me/${kind}`, async (req, res) => {
      noBody(req);
      await domain.unlink(session(req), kind);
      res.status(204).end();
    });
  }
}
