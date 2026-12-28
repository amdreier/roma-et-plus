import { isIP } from 'node:net';
import { ApiError } from '@rep/common';

/** Header is meaningful only after frontend service authentication. Do not use forwarded headers. */
export function publicIpv4(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const address = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (isIP(address) !== 4) return undefined;
  const [a = 0, b = 0, c = 0] = address.split('.').map(Number);
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
    return undefined;
  return address;
}

/** Bounded sliding windows. Never evict live entries to make room for an attacker. */
export class RateLimited extends ApiError {
  constructor(public readonly retryAfter: number) {
    super(429, 'RATE_LIMITED', 'Too many requests. Try again later.');
  }
}
export class Limits {
  private readonly entries = new Map<string, { times: { at: number }[]; window: number }>();
  constructor(
    private readonly maxKeys = 10000,
    private readonly clock = () => performance.now(),
  ) {}
  take(key: string, limit: number, window: number): () => void {
    const now = this.clock();
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxKeys) {
        for (const [k, v] of this.entries)
          if ((v.times.at(-1)?.at ?? 0) + v.window <= now) this.entries.delete(k);
      }
      if (this.entries.size >= this.maxKeys) throw new RateLimited(60);
      entry = { times: [], window };
      this.entries.set(key, entry);
    }
    entry.times = entry.times.filter((t) => t.at + window > now);
    if (entry.times.length >= limit)
      throw new RateLimited(
        Math.max(1, Math.ceil(((entry.times[0]?.at ?? now) + window - now) / 1000)),
      );
    const reservation = { at: now };
    const current = entry;
    current.times.push(reservation);
    return () => {
      current.times = current.times.filter((t) => t !== reservation);
      if (current.times.length === 0 && this.entries.get(key) === current) this.entries.delete(key);
    };
  }
}
