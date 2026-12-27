import { isIP } from 'node:net';

export function uuidToBinary(value: string): Buffer {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))
    throw new Error('Invalid canonical UUID');
  return Buffer.from(value.replaceAll('-', ''), 'hex');
}

export function binaryToUuid(value: Buffer): string {
  if (value.length !== 16) throw new Error('Invalid binary UUID');
  const hex = value.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function uint64String(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,19})$/.test(value) ||
    BigInt(value) > 18446744073709551615n
  )
    throw new Error('Invalid unsigned 64-bit decimal');
  return value;
}

export function ipv4ToBinary(value: string): Buffer {
  if (isIP(value) !== 4) throw new Error('Invalid IPv4');
  return Buffer.from(value.split('.').map(Number));
}

/** Lossless SQL strings must be retained for comparisons; truncate only for public API timestamps. */
export function sqlUtcToIso(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test(value))
    throw new Error('Invalid SQL UTC timestamp');
  const iso = value.slice(0, 23).replace(' ', 'T') + 'Z';
  if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString() !== iso)
    throw new Error('Invalid SQL UTC timestamp');
  return iso;
}
