import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ApiError } from '@rep/common';

const prefix = 'scrypt$v1$p1$131072$8$1$';
export function validPassword(value: string): boolean {
  return (
    value.length <= 256 &&
    [...value].length >= 15 &&
    [...value].length <= 128 &&
    Buffer.byteLength(value, 'utf8') <= 512 &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}
export function requirePassword(value: string): void {
  if (!validPassword(value))
    throw new ApiError(
      422,
      'PASSWORD_INVALID',
      'Password must contain 15–128 Unicode characters and at most 512 UTF-8 bytes.',
    );
}

/** No waiting queue: reject overload before allocating scrypt memory. */
export class Passwords {
  private active = 0;
  constructor(private readonly pepper: Buffer) {
    if (pepper.length !== 32) throw new Error('Invalid pepper');
  }
  private async derive(password: string, salt: Buffer): Promise<Buffer> {
    if (this.active >= 2)
      throw new ApiError(503, 'AUTH_BUSY', 'Authentication temporarily busy. Try again later.');
    this.active++;
    const input = createHmac('sha256', this.pepper).update(password, 'utf8').digest();
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        scrypt(
          input,
          salt,
          32,
          { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
          (error, result) => {
            if (error)
              reject(
                new ApiError(503, 'AUTH_UNAVAILABLE', 'Authentication temporarily unavailable.'),
              );
            else resolve(result);
          },
        );
      });
    } finally {
      input.fill(0);
      this.active--;
    }
  }
  async hash(password: string): Promise<string> {
    requirePassword(password);
    const salt = randomBytes(16);
    return (
      prefix +
      salt.toString('base64url') +
      '$' +
      (await this.derive(password, salt)).toString('base64url')
    );
  }
  async verify(password: string, encoded: string): Promise<boolean> {
    if (!validPassword(password) || !encoded.startsWith(prefix)) return false;
    const parts = encoded.slice(prefix.length).split('$');
    const saltText = parts[0] ?? '',
      hashText = parts[1] ?? '';
    if (
      parts.length !== 2 ||
      !/^[A-Za-z0-9_-]{22}$/.test(saltText) ||
      !/^[A-Za-z0-9_-]{43}$/.test(hashText)
    )
      return false;
    const salt = Buffer.from(saltText, 'base64url'),
      expected = Buffer.from(hashText, 'base64url');
    if (
      salt.length !== 16 ||
      expected.length !== 32 ||
      salt.toString('base64url') !== saltText ||
      expected.toString('base64url') !== hashText
    )
      return false;
    return timingSafeEqual(expected, await this.derive(password, salt));
  }
}
