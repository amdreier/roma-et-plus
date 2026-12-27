import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { databaseErrorCode } from './transactions.js';
import { sqlUtcToIso, uuidToBinary } from './values.js';

export interface MinecraftLoginEvent {
  eventId: string;
  minecraftUuid: string;
  username: string;
  ip: Buffer;
  /** Canonical UTC SQL timestamp with six fractional digits. */
  loggedInAt: string;
}

export class LoginEventConflict extends Error {
  constructor() {
    super('Existing Minecraft login event ID has different contents');
  }
}

/** Append-only; called in a READ COMMITTED backend transaction. Source correlation,
 * authenticity, and timestamp normalization belong to the collector/API (Phase 6). */
export async function recordMinecraftLogin(
  connection: PoolConnection,
  event: MinecraftLoginEvent,
): Promise<'inserted' | 'replayed'> {
  uuidToBinary(event.eventId);
  const uuid = uuidToBinary(event.minecraftUuid);
  if (!/^[A-Za-z0-9_]{1,16}$/.test(event.username)) throw new Error('Invalid Minecraft username');
  if (event.ip.length !== 4 && event.ip.length !== 16) throw new Error('Invalid binary IP address');
  const mappedPrefix = Buffer.from('00000000000000000000ffff', 'hex');
  const ip =
    event.ip.length === 16 && event.ip.subarray(0, 12).equals(mappedPrefix)
      ? event.ip.subarray(12)
      : event.ip;
  sqlUtcToIso(event.loggedInAt); // validate; retain full microseconds for equality
  try {
    await connection.execute(
      'INSERT INTO minecraft_logins (event_id,minecraft_uuid,username,ip,logged_in_at) VALUES (?,?,?,?,?)',
      [event.eventId, uuid, event.username, ip, event.loggedInAt],
    );
    return 'inserted';
  } catch (error) {
    if (databaseErrorCode(error) !== 'ER_DUP_ENTRY') throw error;
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT minecraft_uuid,username,ip,logged_in_at FROM minecraft_logins WHERE event_id=?',
      [event.eventId],
    );
    const row = rows[0];
    if (
      !row ||
      rows.length !== 1 ||
      !Buffer.isBuffer(row.minecraft_uuid) ||
      !row.minecraft_uuid.equals(uuid) ||
      row.username !== event.username ||
      !Buffer.isBuffer(row.ip) ||
      !row.ip.equals(ip) ||
      row.logged_in_at !== event.loggedInAt
    )
      throw new LoginEventConflict();
    return 'replayed';
  }
}
