import { validPlayer, validUuid } from '@rep/integrations';
import type { Player } from '@rep/integrations';
import { COLORS } from './scoreboard.js';
import type { Team, Scoreboard } from './scoreboard.js';
export type Nation = { id: string; display: string; color: string };
export type Linked = { userId: number; uuid: string; username: string; nation: string | null };
export type Desired = { nations: Nation[]; linked: Linked[] };
export type Expected = Nation & { members: string[] };
export type Projection = { teams: Expected[]; online: Map<string, Player>; unresolved: number };
export type Operation = {
  command: string;
  success: string;
  grant?: { username: string; onlineUuid: string | null };
};
const safeId = (s: string) => /^[A-Za-z0-9_-]{1,128}$/.test(s) && !/[^A-Za-z0-9_-]/.test(s);
const validId = (s: string) => safeId(s) && s.length <= 32 && s === s.toLowerCase();
const literal = (s: string) => JSON.stringify({ text: s });
const check = (ok: unknown) => {
  if (!ok) throw new Error('Unsupported or ambiguous scoreboard state');
};
export function project(desired: Desired, players: Player[]): Projection {
  const teams = new Map<string, Expected>();
  for (const n of desired.nations) {
    check(
      validId(n.id) &&
        !teams.has(n.id) &&
        COLORS.includes(n.color) &&
        typeof n.display === 'string' &&
        [...n.display].length <= 80 &&
        n.display.trim() !== '' &&
        !/[\p{Cc}\p{Cs}]/u.test(n.display),
    );
    teams.set(n.id, { ...n, members: [] });
  }
  const online = new Map<string, Player>(),
    names = new Map<string, string>();
  for (const p of players) {
    check(
      validUuid(p.uuid) &&
        validPlayer(p.username) &&
        !online.has(p.uuid) &&
        !names.has(p.username.toLowerCase()),
    );
    online.set(p.uuid, p);
    names.set(p.username.toLowerCase(), p.uuid);
  }
  const linkedIds = new Set<string>(),
    candidates = new Map<string, Linked[]>();
  for (const link of desired.linked) {
    check(
      Number.isSafeInteger(link.userId) &&
        link.userId > 0 &&
        validUuid(link.uuid) &&
        validPlayer(link.username) &&
        !linkedIds.has(link.uuid) &&
        (link.nation === null || teams.has(link.nation)),
    );
    linkedIds.add(link.uuid);
    const username = online.get(link.uuid)?.username ?? link.username;
    const name = username.toLowerCase();
    const group = candidates.get(name) ?? [];
    group.push({ ...link, username });
    candidates.set(name, group);
  }
  let unresolved = 0;
  for (const [name, group] of candidates) {
    // An authenticated online identity takes precedence. An offline cache must
    // not assign a name currently held by someone else (even an unlinked player).
    const live = names.get(name);
    for (const l of group) {
      if (l.nation === null) continue;
      if (live !== undefined ? live !== l.uuid : group.length !== 1) {
        unresolved++;
        continue;
      }
      teams.get(l.nation)!.members.push(l.username);
    }
  }
  return {
    teams: [...teams.values()]
      .map((t) => ({ ...t, members: t.members.sort() }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    online,
    unresolved,
  };
}
export function planTeams(actual: Scoreboard, wanted: Projection): Operation[] {
  // No broad selector or interpolation of arbitrary scoreboard names. Refuse
  // unsupported team IDs; owners can adopt/rename/remove them during maintenance.
  check(wanted.unresolved === 0 && actual.teams.every((t) => safeId(t.id)));
  const ops: Operation[] = [];
  const add = (command: string, success: string) => ops.push({ command, success });
  const targets = new Map(wanted.teams.map((t) => [t.id, t]));
  const existing = new Map(actual.teams.map((t) => [t.id, t]));
  const emptied = new Set<string>();
  // Remove obsolete teams first; clear obsolete entries on retained teams before
  // grants, so a later leave command cannot undo a move to another team.
  for (const t of actual.teams) {
    const next = targets.get(t.id);
    if (!next) {
      add(`team remove ${t.id}`, 'Removed team ');
      continue;
    }
    const stale = t.members.filter((p) => !next.members.includes(p));
    if (stale.some((p) => !validPlayer(p))) {
      // UUID literals, selectors, whitespace, or fake holders cannot safely be
      // passed to ScoreHolderArgument. Empty this exact team and rebuild it.
      add(`team empty ${t.id}`, 'Removed ');
      emptied.add(t.id);
    } else for (const p of stale) add(`team leave ${p}`, 'Removed ');
  }
  for (const t of wanted.teams) {
    const old = existing.get(t.id);
    if (!old) add(`team add ${t.id} ${literal(t.display)}`, 'Created team ');
    else if (old.display !== t.display)
      add(`team modify ${t.id} displayName ${literal(t.display)}`, 'Updated the name of team ');
    if (!old || old.color !== t.color)
      add(`team modify ${t.id} color ${t.color}`, 'Updated the color for team ');
    for (const p of t.members) {
      if (old?.members.includes(p) && !emptied.has(t.id)) continue;
      const player = [...wanted.online.values()].find((v) => v.username === p);
      const command = player
        ? `execute as ${player.uuid} if entity @s[type=minecraft:player] run team join ${t.id} @s`
        : `team join ${t.id} ${p}`;
      ops.push({
        command,
        success: 'Added ',
        grant: { username: p, onlineUuid: player?.uuid ?? null },
      });
    }
  }
  return ops;
}
function equalMembers(a: string[], b: string[]) {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
export function matchesTeams(actual: Scoreboard, wanted: Projection): boolean {
  return (
    wanted.unresolved === 0 &&
    actual.teams.length === wanted.teams.length &&
    wanted.teams.every((t) => {
      const a = actual.teams.find((v) => v.id === t.id);
      return (
        a !== undefined &&
        a.display === t.display &&
        a.color === t.color &&
        equalMembers(a.members, t.members)
      );
    })
  );
}
export function preservesUnmanaged(
  before: Scoreboard,
  after: Scoreboard,
  wanted: Projection,
): boolean {
  return wanted.teams.every((t) => {
    const old: Team | undefined = before.teams.find((v) => v.id === t.id);
    return old === undefined || after.teams.find((v) => v.id === t.id)?.unmanaged === old.unmanaged;
  });
}
export function sameProjection(a: Projection, b: Projection): boolean {
  return a.unresolved === b.unresolved && JSON.stringify(a.teams) === JSON.stringify(b.teams);
}
