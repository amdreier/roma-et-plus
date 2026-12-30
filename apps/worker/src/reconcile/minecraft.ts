import { randomBytes } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { binaryToUuid, uuidToBinary, transaction } from '@rep/database';
import { parsePlayers } from '@rep/integrations';
import type { CommandPort, Player } from '@rep/integrations';
import { readScoreboard } from './scoreboard.js';
import type { Scoreboard } from './scoreboard.js';
import {
  project,
  planTeams,
  matchesTeams,
  preservesUnmanaged,
  sameProjection,
} from './minecraft-plan.js';
import type { Desired } from './minecraft-plan.js';
import type { PassContext, ReconciliationAdapter } from './pass.js';
import type { Finish } from './store.js';

export type Boundary = {
  signal: AbortSignal;
  beforeRead: () => Promise<void>;
  beforeMutation: () => Promise<void>;
};
export async function readDesiredTeams(c: PoolConnection): Promise<Desired> {
  const [n] = await c.query<RowDataPacket[]>(
    'SELECT identifier,COALESCE(display_name,identifier) AS display,color FROM nations ORDER BY id',
  );
  const [m] = await c.query<RowDataPacket[]>(
    'SELECT m.user_id,m.uuid,m.username,n.identifier AS nation FROM minecraft_accounts m JOIN users u ON u.id=m.user_id LEFT JOIN nations n ON n.id=u.nation_id ORDER BY m.user_id',
  );
  return {
    nations: n.map((r) => ({
      id: String(r.identifier),
      display: String(r.display),
      color: String(r.color),
    })),
    linked: m.map((r) => ({
      userId: Number(r.user_id),
      uuid: binaryToUuid(r.uuid),
      username: String(r.username),
      nation: r.nation === null ? null : String(r.nation),
    })),
  };
}
// A unique, undisplayed objective dirties the scoreboard and proves the saved
// file is from THIS save. save-all flush alone can report success after IO errors.
// Only use in a controlled managed-mode lab. Not a production polling mechanism.
export async function freshScoreboard(
  rcon: CommandPort,
  path: string,
  b: Boundary,
  report: (marker: string) => void,
): Promise<Scoreboard> {
  const marker = 'repv' + randomBytes(6).toString('hex');
  report(marker); // synthetic identifier, never a credential
  const cmd = async (command: string, expect: (s: string) => boolean) => {
    await b.beforeMutation();
    b.signal.throwIfAborted();
    const response = await rcon.command(command, b.signal);
    if (!expect(response)) throw new Error('Scoreboard command not confirmed');
  };
  const save = () =>
    cmd('save-all flush', (s) => s.includes('Saved the game') && !s.includes('Unable to save'));
  const read = async () => {
    await b.beforeRead();
    b.signal.throwIfAborted();
    return readScoreboard(path);
  };
  // Do not blindly delete after an ambiguous creation or after the pass loses
  // authority. A known marker is printed for controlled operator cleanup.
  await cmd(
    `scoreboard objectives add ${marker} dummy`,
    (s) => s === `Created new objective [${marker}]`,
  );
  await save();
  const marked = await read();
  if (!marked.objectives.includes(marker)) throw new Error('Freshness marker missing');
  await cmd(`scoreboard objectives remove ${marker}`, (s) => s === `Removed objective [${marker}]`);
  await save();
  const clean = await read();
  if (
    clean.objectives.includes(marker) ||
    JSON.stringify(clean.teams) !== JSON.stringify(marked.teams)
  )
    throw new Error('Scoreboard changed during observation');
  return clean;
}
const retry = (code: string, delaySeconds = 5): Finish => ({
  kind: 'retry',
  code,
  delaySeconds,
  laneBackoff: false,
});
export function minecraftAdapter(
  pool: Pool,
  rcon: CommandPort,
  path: string,
  report: (marker: string) => void,
  allowApply: boolean,
): ReconciliationAdapter<Desired> {
  return {
    readDesired: readDesiredTeams,
    async execute(ctx: PassContext<Desired>): Promise<Finish> {
      // Observe mode must not create markers or force world saves. Persisted
      // inspection is a separate operator action; live observation remains gated.
      if (ctx.snapshot.mode !== 'managed') return retry('LIVE_OBSERVATION_DEFERRED', 60);
      const players = async (): Promise<Player[]> => {
        await ctx.beforeRead();
        return parsePlayers(await rcon.command('list uuids', ctx.signal));
      };
      const desired = ctx.snapshot.data;
      const firstPlayers = await players(),
        expected = project(desired, firstPlayers);
      // Cached names are informational, bound to the unchanged account UUID and
      // observed old name. No desired revision advance merely for observation.
      for (const link of desired.linked) {
        const online = expected.online.get(link.uuid);
        if (online && online.username !== link.username) {
          await ctx.beforeRead();
          const [result] = await transaction(pool, (c) =>
            c.execute<ResultSetHeader>(
              'UPDATE minecraft_accounts SET username=?,observed_at=UTC_TIMESTAMP(6) WHERE user_id=? AND uuid=? AND BINARY username=?',
              [online.username, link.userId, uuidToBinary(link.uuid), link.username],
            ),
          );
          if (result.affectedRows !== 1) return retry('IDENTITY_CHANGED');
        }
      }
      // Update local snapshot's cache for final projection if a player disconnects.
      const refreshed: Desired = {
        ...desired,
        linked: desired.linked.map((l) => ({
          ...l,
          username: expected.online.get(l.uuid)?.username ?? l.username,
        })),
      };
      if (expected.unresolved) return retry('AMBIGUOUS_PLAYER_NAME', 60);
      const before = await freshScoreboard(rcon, path, ctx, report);
      const plan = planTeams(before, expected);
      if (!allowApply && plan.length) return retry('APPLY_NOT_APPROVED', 30);
      // Bounded progress. Never certify a partial plan.
      for (const op of plan.slice(0, 24)) {
        if (op.grant) {
          const live = await players(),
            current = project(refreshed, live);
          const target = live.find(
            (p) => p.username.toLowerCase() === op.grant!.username.toLowerCase(),
          );
          if (!sameProjection(expected, current) || (target?.uuid ?? null) !== op.grant.onlineUuid)
            return retry('ONLINE_IDENTITY_CHANGED');
        }
        await ctx.beforeMutation();
        const response = await rcon.command(op.command, ctx.signal);
        if (!response.startsWith(op.success)) return retry('TEAM_COMMAND_UNCONFIRMED');
      }
      if (plan.length > 24) return retry('TEAM_BATCH_PARTIAL');
      const after = plan.length ? await freshScoreboard(rcon, path, ctx, report) : before;
      const final = project(refreshed, await players());
      if (
        !sameProjection(expected, final) ||
        !matchesTeams(after, final) ||
        !preservesUnmanaged(before, after, final)
      )
        return retry('TEAM_READBACK_MISMATCH');
      return { kind: 'verified' };
    },
  };
}
