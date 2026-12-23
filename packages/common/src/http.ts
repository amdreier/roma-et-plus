import express from 'express';
import type { ErrorRequestHandler, RequestHandler, Express } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { API_VERSION } from '@rep/contracts';
import { newTrace, receiveTrace, traceStorage } from './trace.js';
import { createLogger } from './log.js';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function serviceMatches(authorization: string | undefined, secret: string): boolean {
  const match = authorization?.match(/^Bearer ([0-9a-f]{64})$/);
  if (!match?.[1] || !/^[0-9a-f]{64}$/.test(secret)) return false;
  return timingSafeEqual(Buffer.from(match[1], 'hex'), Buffer.from(secret, 'hex'));
}

export function createHttpApp(options: {
  service: string;
  release: string;
  frontendSecret?: string;
}) {
  const app = express();
  const log = createLogger(options.service, options.release);
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', false);
  app.use((req, res, next) => {
    const health = req.method === 'GET' && ['/health/live', '/health/ready'].includes(req.path);
    const trusted =
      !health &&
      options.frontendSecret !== undefined &&
      serviceMatches(req.get('authorization'), options.frontendSecret);
    const ctx = trusted
      ? receiveTrace(req.get('traceparent'), req.get('x-request-id'))
      : newTrace();
    traceStorage.run(ctx, () => {
      const started = performance.now();
      res.set({
        'X-Request-ID': ctx.requestId,
        'X-REP-API-Version': API_VERSION,
        'X-REP-Service-Version': options.release,
        'Cache-Control': 'no-store',
      });
      res.on('finish', () =>
        traceStorage.run(ctx, () =>
          log('info', {
            action: 'http.request',
            status: res.statusCode,
            durationMs: Math.round(performance.now() - started),
            outcome: res.statusCode < 400 ? 'success' : 'failure',
          }),
        ),
      );
      next();
    });
  });
  // These report scaffold process readiness only, not production integration health.
  app.get('/health/live', (_req, res) => {
    res.json({ data: { status: 'ok' } });
  });
  app.get('/health/ready', (_req, res) => {
    res.json({ data: { status: 'ok', mode: 'scaffold' } });
  });
  const requireFrontend: RequestHandler = (req, _res, next) => {
    if (
      !options.frontendSecret ||
      !serviceMatches(req.get('authorization'), options.frontendSecret)
    )
      return next(new ApiError(401, 'SERVICE_UNAUTHORIZED', 'Service authentication required.'));
    const version = req.get('x-rep-api-version');
    if (version === undefined)
      return next(new ApiError(400, 'API_VERSION_REQUIRED', 'API contract version required.'));
    if (version !== API_VERSION)
      return next(new ApiError(400, 'API_VERSION_UNSUPPORTED', 'Unsupported API contract.'));
    if (!/^[A-Za-z0-9._+-]{1,64}$/.test(req.get('x-rep-client-version') ?? ''))
      return next(new ApiError(400, 'CLIENT_VERSION_INVALID', 'Client release required.'));
    next();
  };
  return { app, log, requireFrontend };
}

export function finishHttpApp(app: Express, log: ReturnType<typeof createLogger>) {
  app.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Not found.')));
  const handler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const known = error instanceof ApiError;
    const code = known ? error.code : 'INTERNAL_ERROR';
    const status = known ? error.status : 500;
    log(status >= 500 ? 'error' : 'info', {
      action: 'http.error',
      errorCode: code,
      status,
      outcome: 'failure',
    });
    res.status(status).json({
      error: {
        code,
        message: known ? error.message : 'Internal error.',
        requestId: traceStorage.getStore()?.requestId ?? newTrace().requestId,
      },
    });
  };
  app.use(handler);
}

export function listen(app: Express, port: number, log: ReturnType<typeof createLogger>) {
  const server = app.listen(port, '0.0.0.0', () =>
    log('info', { action: 'service.listen', outcome: 'started' }),
  );
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.on('error', () => {
    log('error', { action: 'service.listen', errorCode: 'LISTEN_FAILED', outcome: 'failure' });
    process.exitCode = 1;
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const timer = setTimeout(() => {
      server.closeAllConnections();
      process.exitCode = 1;
    }, 5_000);
    timer.unref();
    server.close((error) => {
      clearTimeout(timer);
      if (error) process.exitCode = 1;
    });
    server.closeIdleConnections();
    log('info', { action: 'service.shutdown', outcome: 'started' });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return server;
}
