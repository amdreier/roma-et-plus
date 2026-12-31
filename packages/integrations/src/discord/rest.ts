import { setTimeout as sleep } from 'node:timers/promises';

export class DiscordFailure extends Error {
  constructor(
    readonly code: string,
    readonly retrySeconds = 5,
  ) {
    super(code);
  }
}
export type JsonObject = Record<string, unknown>;
export function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
  return value as JsonObject;
}
export function objects(value: unknown, max = 10000): JsonObject[] {
  if (!Array.isArray(value) || value.length > max)
    throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
  return value.map(object);
}
export function snowflake(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(value) ||
    BigInt(value) > 18446744073709551615n
  )
    throw new DiscordFailure('DISCORD_INVALID_ID');
  return value;
}
export function bits(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,29})$/.test(value))
    throw new DiscordFailure('DISCORD_INVALID_PERMISSIONS');
  return BigInt(value);
}
function seconds(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(String(value))) return 0;
  const n = Math.ceil(Number(value));
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** Single-concurrency, fixed-origin client. No automatic mutation retries. */
export class DiscordRest {
  #token: string;
  #busy = false;
  #next = 0;
  #limitedUntil = 0;
  #routeUntil = new Map<string, number>();
  #bucketUntil = new Map<string, number>();
  #routeBuckets = new Map<string, string>();
  constructor(
    token: string,
    private readonly transport: typeof fetch = fetch,
    private readonly gapMs = 1000,
  ) {
    if (!/^[A-Za-z0-9_.-]{20,256}$/.test(token)) throw new DiscordFailure('DISCORD_INVALID_TOKEN');
    this.#token = token;
  }
  get retrySeconds(): number {
    let until = this.#limitedUntil;
    for (const deadline of this.#routeUntil.values()) until = Math.max(until, deadline);
    for (const deadline of this.#bucketUntil.values()) until = Math.max(until, deadline);
    return Math.max(0, Math.ceil((until - performance.now()) / 1000));
  }
  async request(
    method: 'GET' | 'POST',
    path: string,
    signal: AbortSignal,
    body?: JsonObject,
    reason?: string,
    beforeSend?: () => Promise<void>,
  ): Promise<unknown> {
    if (!/^\/[a-zA-Z0-9@_/?&=.-]+$/.test(path) || path.includes('..') || path.startsWith('//'))
      throw new DiscordFailure('DISCORD_INVALID_PATH');
    if (this.#busy) throw new DiscordFailure('DISCORD_BUSY');
    this.#busy = true;
    try {
      const globalDelay = Math.ceil((this.#limitedUntil - performance.now()) / 1000);
      if (globalDelay > 0) throw new DiscordFailure('DISCORD_RATE_LIMIT', globalDelay);

      const routePath = path.split('?')[0] ?? path;
      const majorMatch = /^\/(guilds|channels)\/([0-9]+)(?:\/|$)/.exec(routePath);
      const major = majorMatch ? `${majorMatch[1]}:${majorMatch[2]}` : '';
      const route = `${method}:${routePath.replace(/\/[0-9]+(?=\/|$)/g, '/:id')}:${major}`;
      const bucket = this.#routeBuckets.get(route);
      const wait =
        Math.max(
          this.#next,
          this.#routeUntil.get(route) ?? 0,
          bucket ? (this.#bucketUntil.get(bucket) ?? 0) : 0,
        ) - performance.now();
      if (wait > 0) await sleep(wait, undefined, { signal });
      await beforeSend?.();
      signal.throwIfAborted();
      const headers: Record<string, string> = {
        Authorization: 'Bot ' + this.#token,
        'User-Agent': 'DiscordBot (https://github.com/amdreier/roma-et-plus, 0.1)',
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (reason !== undefined) headers['X-Audit-Log-Reason'] = encodeURIComponent(reason);
      let res: Response;
      try {
        res = await this.transport('https://discord.com/api/v10' + path, {
          method,
          headers,
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        throw new DiscordFailure('DISCORD_TRANSPORT');
      }
      const headerDelay = Math.max(
        seconds(res.headers.get('Retry-After')),
        seconds(res.headers.get('X-RateLimit-Reset-After')),
      );
      const bucketHeader = res.headers.get('X-RateLimit-Bucket');
      const responseBucket = bucketHeader ? `${major}:${bucketHeader}` : undefined;

      if (responseBucket) this.#routeBuckets.set(route, responseBucket);

      if (res.headers.get('X-RateLimit-Remaining') === '0') {
        const until = performance.now() + 1000 * Math.max(1, headerDelay);
        this.#routeUntil.set(route, until);
        if (responseBucket) this.#bucketUntil.set(responseBucket, until);
      }

      // A real 429 still triggers conservative lane-wide backoff.
      if (res.status === 429) {
        this.#limitedUntil = Math.max(
          this.#limitedUntil,
          performance.now() + 1000 * (headerDelay || 300),
        );
      }
      let raw: Buffer[] = [],
        size = 0;
      const reader = res.body?.getReader();
      try {
        if (reader)
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 4 * 1024 * 1024) {
              await reader.cancel();
              throw new DiscordFailure('DISCORD_RESPONSE_LIMIT');
            }
            raw.push(Buffer.from(part.value));
          }
      } catch {
        throw new DiscordFailure('DISCORD_RESPONSE_INCOMPLETE', Math.max(5, this.retrySeconds));
      }
      let parsed: unknown = null;
      try {
        if (size) parsed = JSON.parse(Buffer.concat(raw).toString('utf8')) as unknown;
      } catch {
        if (res.ok) throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
      }
      raw = [];
      if (res.status === 429) {
        const data =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as JsonObject)
            : {};
        const delay = Math.max(headerDelay, seconds(data.retry_after), this.retrySeconds, 1);
        this.#limitedUntil = Math.max(this.#limitedUntil, performance.now() + delay * 1000);
        throw new DiscordFailure('DISCORD_RATE_LIMIT', delay);
      }
      if (!res.ok)
        throw new DiscordFailure(`DISCORD_HTTP_${res.status}`, Math.max(5, this.retrySeconds));
      return parsed;
    } finally {
      this.#busy = false;
      this.#next = performance.now() + this.gapMs;
    }
  }
}
