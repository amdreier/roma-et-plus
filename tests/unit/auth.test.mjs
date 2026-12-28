import { describe, expect, it } from 'vitest';
import { Passwords, validPassword } from '../../apps/backend/dist/auth/password.js';
import { Limits, publicIpv4 } from '../../apps/backend/dist/auth/limits.js';
import { newToken, tokenDigest, validUsername } from '../../apps/backend/dist/auth/service.js';

describe('authentication primitives', () => {
  it('preserves exact Unicode password bytes and bounds size', () => {
    expect(validPassword('😀'.repeat(128))).toBe(true);
    expect(validPassword('😀'.repeat(129))).toBe(false);
    expect(validPassword('a'.repeat(14))).toBe(false);
    expect(validPassword('a'.repeat(20) + '\ud800')).toBe(false);
    expect(validUsername('Name.123')).toBe(true);
    expect(validUsername('Name\n')).toBe(false);
  });
  it('uses peppered, salted, versioned scrypt and rejects invalid formats', async () => {
    const a = new Passwords(Buffer.alloc(32, 1));
    const b = new Passwords(Buffer.alloc(32, 2));
    const password = ' A long synthetic password é ';
    const hash = await a.hash(password);
    expect(hash).toMatch(/^scrypt\$v1\$p1\$131072\$8\$1\$/);
    expect(await a.verify(password, hash)).toBe(true);
    expect(await a.verify(password.normalize('NFD'), hash)).toBe(false);
    expect(await b.verify(password, hash)).toBe(false);
    expect(await a.hash(password)).not.toBe(hash);
    expect(await a.verify(password, hash.replace('131072', '999999999'))).toBe(false);
    const work = [a.hash(password), a.hash(password)];
    try {
      await expect(a.hash(password)).rejects.toMatchObject({ code: 'AUTH_BUSY' });
    } finally {
      await Promise.all(work);
    }
  }, 30000);
  it('uses opaque canonical 32-byte tokens', () => {
    const raw = newToken();
    expect(raw).toHaveLength(43);
    expect(tokenDigest(raw)).toHaveLength(32);
    expect(newToken()).not.toBe(raw);
    for (const value of [undefined, '', raw + '=', raw + '\n', 'a'.repeat(43)])
      expect(tokenDigest(value)).toBeUndefined();
  });
  it('rejects non-public or ambiguous IPv4 source assertions', () => {
    expect(publicIpv4('8.8.4.4')).toBe('8.8.4.4');
    expect(publicIpv4('::ffff:8.8.4.4')).toBe('8.8.4.4');
    for (const s of [
      undefined,
      '127.0.0.1',
      '10.0.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '203.0.113.1',
      '198.18.0.1',
      '224.0.0.1',
      '8.8.4.4, 8.8.8.8',
      '::1',
    ])
      expect(publicIpv4(s)).toBeUndefined();
  });
  it('bounds limiter keys and expires old windows without evicting live entries', () => {
    let now = 0;
    const limits = new Limits(2, () => now);
    limits.take('a', 1, 100);
    limits.take('b', 1, 100);
    expect(() => limits.take('a', 1, 100)).toThrow();
    expect(() => limits.take('c', 1, 100)).toThrow();
    now = 101;
    limits.take('c', 1, 100);
    expect(() => limits.take('c', 1, 100)).toThrow();
  });
});
