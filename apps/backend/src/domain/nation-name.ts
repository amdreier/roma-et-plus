import { ApiError } from '@rep/common';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
export const displayNameKey = (value: string): string =>
  value.trim().normalize('NFC').toLowerCase().normalize('NFC');
/** Caller holds the membership mutex. Compare the effective display name, including identifier fallback. */
export async function ensureUniqueDisplayName(
  c: PoolConnection,
  name: string,
  except?: number,
): Promise<void> {
  const [rows] = await c.query<RowDataPacket[]>('SELECT id,identifier,display_name FROM nations');
  if (
    rows.some(
      (r) =>
        r.id !== except && displayNameKey(r.display_name ?? r.identifier) === displayNameKey(name),
    )
  ) {
    throw new ApiError(409, 'NATION_NAME_EXISTS', 'That nation display name is already in use.');
  }
}
