import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { binaryToUuid, transaction } from '@rep/database';
import { DiscordFailure, marker, snowflake } from '@rep/integrations';
import type { Intent, Kind } from '@rep/integrations';

export type ProvisionPort = {
  create(intent: Intent): Promise<string>;
  recover(intent: Intent): Promise<string | null>;
  verify(intent: Intent, id: string): Promise<void>;
};
type RecordState = 'prepared' | 'attempted' | 'resolved' | 'blocked';
type Stored = Intent & { state: RecordState; id: string | null };
const columns = { role: 'role_id', text: 'text_channel_id', voice: 'voice_channel_id' } as const;
function column(kind: Kind): string {
  if (!Object.hasOwn(columns, kind)) throw new DiscordFailure('DISCORD_INVALID_INTENT');
  return columns[kind];
}
async function ownership(
  c: PoolConnection,
  nationId: number,
  kind: Kind,
  generation: string,
  requireActive: boolean,
): Promise<RowDataPacket> {
  const [g] = await c.query<RowDataPacket[]>('SELECT generation FROM deployment_state WHERE id=1');
  if (!Buffer.isBuffer(g[0]?.generation) || binaryToUuid(g[0].generation) !== generation)
    throw new DiscordFailure('DISCORD_GENERATION_CHANGED');
  const [r] = await c.execute<RowDataPacket[]>(
    `SELECT phase,${column(kind)} AS mapped FROM discord_nation_resources WHERE nation_id=? FOR UPDATE`,
    [nationId],
  );
  if (
    r.length !== 1 ||
    !r[0] ||
    (requireActive && !['provisioning', 'active'].includes(r[0].phase))
  )
    throw new DiscordFailure('DISCORD_RESOURCE_RETIRED');
  return r[0];
}
async function existing(c: PoolConnection, nationId: number, kind: Kind): Promise<Stored | null> {
  const [rows] = await c.execute<RowDataPacket[]>(
    'SELECT nonce,state,resource_id FROM discord_resource_intents WHERE nation_id=? AND kind=? FOR UPDATE',
    [nationId, kind],
  );
  // This checkpoint never recreates resources or clears historical intents.
  if (rows.length > 1) throw new DiscordFailure('DISCORD_MULTIPLE_INTENTS');
  const r = rows[0];
  if (!r) return null;
  if (!['prepared', 'attempted', 'resolved', 'blocked'].includes(r.state))
    throw new DiscordFailure('DISCORD_INVALID_INTENT');
  const i: Stored = {
    nonce: String(r.nonce),
    kind,
    state: r.state,
    id: r.resource_id === null ? null : snowflake(r.resource_id),
  };
  marker(i);
  return i;
}
async function prepare(
  pool: Pool,
  nationId: number,
  kind: Kind,
  generation: string,
): Promise<Stored> {
  return transaction(pool, async (c) => {
    const r = await ownership(c, nationId, kind, generation, true);
    const i = await existing(c, nationId, kind);
    if (i) {
      if (
        i.state === 'resolved'
          ? i.id === null || r.mapped !== i.id
          : r.mapped !== null || i.id !== null
      )
        throw new DiscordFailure('DISCORD_MAPPING_CONFLICT');
      return i;
    }
    if (r.mapped !== null) throw new DiscordFailure('DISCORD_MAPPING_WITHOUT_INTENT');
    const next: Stored = { nonce: randomUUID(), kind, state: 'prepared', id: null };
    await c.execute(
      "INSERT INTO discord_resource_intents (nation_id,kind,nonce,state) VALUES (?,?,?,'prepared')",
      [nationId, kind, next.nonce],
    );
    return next;
  });
}
async function attempt(pool: Pool, nationId: number, i: Stored, generation: string): Promise<void> {
  await transaction(pool, async (c) => {
    const r = await ownership(c, nationId, i.kind, generation, true);
    const found = await existing(c, nationId, i.kind);
    if (r.mapped !== null || found?.nonce !== i.nonce || found.state !== 'prepared')
      throw new DiscordFailure('DISCORD_INTENT_CHANGED');
    const [res] = await c.execute<ResultSetHeader>(
      "UPDATE discord_resource_intents SET state='attempted',updated_at=UTC_TIMESTAMP(6) WHERE nonce=? AND state='prepared'",
      [i.nonce],
    );
    if (res.affectedRows !== 1) throw new DiscordFailure('DISCORD_INTENT_CHANGED');
  });
}
async function resolve(
  pool: Pool,
  nationId: number,
  i: Stored,
  generation: string,
  id: string,
): Promise<void> {
  snowflake(id);
  await transaction(pool, async (c) => {
    // Record confirmed ownership even if nation retired while the request was in flight.
    // Never overwrite the phase or certify current convergence here.
    const r = await ownership(c, nationId, i.kind, generation, false);
    const found = await existing(c, nationId, i.kind);
    if (found?.nonce !== i.nonce || found.state !== 'attempted' || r.mapped !== null)
      throw new DiscordFailure('DISCORD_MAPPING_CONFLICT');
    await c.execute(
      `UPDATE discord_nation_resources SET ${column(i.kind)}=?,updated_at=UTC_TIMESTAMP(6) WHERE nation_id=?`,
      [id, nationId],
    );
    const [res] = await c.execute<ResultSetHeader>(
      "UPDATE discord_resource_intents SET state='resolved',resource_id=?,updated_at=UTC_TIMESTAMP(6) WHERE nonce=? AND state='attempted'",
      [id, i.nonce],
    );
    if (res.affectedRows !== 1) throw new DiscordFailure('DISCORD_INTENT_CHANGED');
  });
}
/** One resource; no member grants, final rename, deletion or convergence certification.
 * Caller must run inside a claimed lane, and the port must revalidate mode/claim
 * immediately before remote operations. A prepared record is not permission to send twice. */
export async function provisionOne(
  pool: Pool,
  port: ProvisionPort,
  nationId: number,
  kind: Kind,
  generation: string,
  beforeMutation: () => Promise<void>,
  report: (intent: Intent) => void,
  simulateLost = false,
): Promise<string> {
  await beforeMutation();
  const i = await prepare(pool, nationId, kind, generation);
  report(i);
  if (i.state === 'blocked') throw new DiscordFailure('DISCORD_INTENT_BLOCKED');
  if (i.state === 'resolved') {
    if (!i.id) throw new DiscordFailure('DISCORD_MAPPING_CONFLICT');
    await port.verify(i, i.id);
    return i.id;
  }
  if (i.state === 'attempted') {
    // Never resubmit an attempted intent. Only evidence-based recovery.
    const id = await port.recover(i);
    if (!id) throw new DiscordFailure('DISCORD_INTENT_UNRESOLVED', 10);
    await resolve(pool, nationId, i, generation, id);
    return id;
  }
  await beforeMutation();
  await attempt(pool, nationId, i, generation);
  // The attempt is durable BEFORE any external POST. If this fails, no retry.
  await beforeMutation();
  const id = await port.create(i);
  if (simulateLost) throw new DiscordFailure('DISCORD_SIMULATED_LOST', 10);
  await resolve(pool, nationId, i, generation, id);
  await port.verify(i, id);
  return id;
}
