import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  loadConfig,
  loadSecret,
  newTrace,
  outboundHeaders,
  receiveTrace,
  traceStorage,
  createLogger,
} from '@rep/common';
import { createMockIntegrations } from '@rep/integrations';
import { createBackend } from '../../apps/backend/dist/app.js';

const secret = 'a'.repeat(64); // synthetic test credential only
const other = 'b'.repeat(64);
const release = '0.1.0';
const config = { REP_MODE: 'test', REP_RELEASE: release, PORT: '8080' };

describe('configuration', () => {
  it('requires explicitly safe mode, version and port', () => {
    expect(loadConfig(config).port).toBe(8080);
    expect(() => loadConfig({ ...config, REP_MODE: 'production' })).toThrow();
    expect(() => loadConfig({ ...config, PORT: '0' })).toThrow();
    expect(() => loadConfig({})).toThrow();
  });
  it('requires exactly one valid secret source', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rep-test-'));
    try {
      const file = join(dir, 'secret');
      writeFileSync(
        file,
        `${secret}
`,
      );
      expect(loadSecret('KEY', { KEY: secret })).toBe(secret);
      expect(loadSecret('KEY', { KEY_FILE: file })).toBe(secret);
      expect(() => loadSecret('KEY', {})).toThrow();
      expect(() => loadSecret('KEY', { KEY: 'short' })).toThrow();
      expect(() => loadSecret('KEY', { KEY: secret, KEY_FILE: file })).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trace and log context', () => {
  it('propagates trace but generates a request ID for each hop', () => {
    const origin = newTrace();
    const headers = outboundHeaders(origin);
    const next = receiveTrace(headers.traceparent, headers['X-Request-ID']);
    expect(next.traceId).toBe(origin.traceId);
    expect(next.parentSpanId).toBe(origin.spanId);
    expect(next.requestId).not.toBe(origin.requestId);
    expect(next.spanId).not.toBe(origin.spanId);
    expect(receiveTrace('00-' + '0'.repeat(32) + '-' + origin.spanId + '-00').traceId).not.toBe(
      '0'.repeat(32),
    );
  });
  it('isolates concurrent async contexts and allowlists log fields', async () => {
    const lines = [];
    const log = createLogger('test', release, (line) => lines.push(JSON.parse(line)));
    const a = newTrace(),
      b = newTrace();
    await Promise.all(
      [a, b].map((ctx) =>
        traceStorage.run(ctx, async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          log('info', { action: 'test', secret });
        }),
      ),
    );
    expect(lines.map((x) => x.traceId).sort()).toEqual([a.traceId, b.traceId].sort());
    expect(JSON.stringify(lines)).not.toContain(secret);
  });
});

describe('private backend HTTP contract', () => {
  let server, base;
  const origin = newTrace();
  const trace = outboundHeaders(origin);
  const headers = {
    Authorization: `Bearer ${secret}`,
    'X-REP-API-Version': '1',
    'X-REP-Client-Version': release,
    ...trace,
  };
  beforeAll(async () => {
    const { app } = createBackend({
      release,
      frontendSecret: secret,
      minecraft: createMockIntegrations(() => new Date('2026-01-01T00:00:00Z')).minecraft,
    });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  it('health is exempt but ignores arbitrary incoming trace/request IDs', async () => {
    const response = await fetch(`${base}/health/live`, { headers: trace });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).not.toBe(trace['X-Request-ID']);
  });
  it('rejects missing and wrong service credentials without trusting trace', async () => {
    for (const auth of [undefined, `Bearer ${other}`]) {
      const response = await fetch(`${base}/server/status`, {
        headers: { ...trace, ...(auth ? { Authorization: auth } : {}) },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('x-request-id')).not.toBe(trace['X-Request-ID']);
    }
  });
  it('requires compatible contract version', async () => {
    const response = await fetch(`${base}/server/status`, {
      headers: { ...headers, 'X-REP-API-Version': '2' },
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('API_VERSION_UNSUPPORTED');
    const missing = { ...headers };
    delete missing['X-REP-API-Version'];
    expect(
      (await (await fetch(`${base}/server/status`, { headers: missing })).json()).error.code,
    ).toBe('API_VERSION_REQUIRED');
  });
  it('returns validated mock status and correlation headers', async () => {
    const response = await fetch(`${base}/server/status`, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-rep-api-version')).toBe('1');
    expect(response.headers.get('x-rep-service-version')).toBe(release);
    expect(response.headers.get('x-request-id')).toBe(trace['X-Request-ID']);
    expect((await response.json()).data).toEqual({
      status: 'unknown',
      observedAt: '2026-01-01T00:00:00.000Z',
    });
  });
  it('rejects missing client release', async () => {
    const missing = { ...headers };
    delete missing['X-REP-Client-Version'];
    const response = await fetch(`${base}/server/status`, { headers: missing });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('CLIENT_VERSION_INVALID');
  });
  it('does not implement mutation routes', async () => {
    const response = await fetch(`${base}/auth/login`, { method: 'POST', headers });
    expect(response.status).toBe(404);
  });
});

describe('offline CLI', () => {
  it.each([
    { args: ['--help'] },
    { args: ['help'] },
    { args: ['--version'] },
    { args: ['user', '--help'] },
    { args: ['nation', 'help'] },
    { args: ['sync', '-h'] },
  ])('shows help/version: $args', ({ args }) => {
    const result = spawnSync(process.execPath, ['apps/backend/dist/cli.js', ...args], {
      encoding: 'utf8',
      env: {},
    });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(0);
  });
  it('rejects unknown commands', () => {
    const result = spawnSync(process.execPath, ['apps/backend/dist/cli.js', 'nonexistent'], {
      encoding: 'utf8',
      env: {},
    });
    expect(result.status).toBe(2);
  });
});
