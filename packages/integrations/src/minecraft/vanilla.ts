import type { ServerStatus } from '@rep/contracts';
import { RconFailure } from './rcon.js';
export interface CommandPort {
  command(command: string, signal?: AbortSignal): Promise<string>;
}
export type Player = { uuid: string; username: string };
export const validPlayer = (s: string) =>
  /^[A-Za-z0-9_]{1,16}$/.test(s) && !/[^A-Za-z0-9_]/.test(s);
export const validUuid = (s: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) &&
  s.length === 36 &&
  s !== '00000000-0000-0000-0000-000000000000';
function invalid(): never {
  throw new RconFailure('PROTOCOL');
}
export function parsePlayers(response: string): Player[] {
  const m = /^There are (\d+) of a max of (\d+) players online: ?(.*)$/u.exec(response);
  if (!m || m[0] !== response) return invalid();
  const count = Number(m[1]),
    max = Number(m[2]);
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(max) || count > 10000 || count > max)
    return invalid();
  const list = m[3] ? m[3].split(', ') : [];
  if (list.length !== count) return invalid();
  const ids = new Set<string>(),
    names = new Set<string>();
  return list.map((entry) => {
    const pair = /^([A-Za-z0-9_]{1,16}) \(([0-9a-f-]{36})\)$/.exec(entry);
    if (
      !pair ||
      pair[0] !== entry ||
      !pair[1] ||
      !pair[2] ||
      !validUuid(pair[2]) ||
      ids.has(pair[2]) ||
      names.has(pair[1].toLowerCase())
    )
      return invalid();
    ids.add(pair[2]);
    names.add(pair[1].toLowerCase());
    return { username: pair[1], uuid: pair[2] };
  });
}
export type Delivery = 'accepted' | 'unavailable' | 'uncertain';
export class VanillaMinecraft {
  private readonly origin: string;
  constructor(
    private readonly rcon: CommandPort,
    origin: string,
    private readonly policy: (mutation: boolean) => Promise<boolean>,
  ) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password)
      throw new RconFailure('INPUT');
    this.origin = url.origin;
  }
  async players(signal?: AbortSignal): Promise<Player[]> {
    if (!(await this.policy(false))) throw new RconFailure('INPUT');
    signal?.throwIfAborted();
    return parsePlayers(await this.rcon.command('list uuids', signal));
  }
  async status(): Promise<ServerStatus> {
    try {
      const players = await this.players();
      return {
        status: 'online',
        playerCount: players.length,
        observedAt: new Date().toISOString(),
      };
    } catch {
      return { status: 'unknown', observedAt: new Date().toISOString() };
    }
  }
  async resolveOnline(username: string, signal: AbortSignal): Promise<Player | null> {
    if (!validPlayer(username)) throw new RconFailure('INPUT');
    return (
      (await this.players(signal)).find(
        (p) => p.username.toLowerCase() === username.toLowerCase(),
      ) ?? null
    );
  }
  async online(uuid: string, signal: AbortSignal): Promise<boolean> {
    if (!validUuid(uuid)) throw new RconFailure('INPUT');
    return (await this.players(signal)).some((p) => p.uuid === uuid);
  }
  async deliver(
    uuid: string,
    token: string,
    purpose: 'verify_mc' | 'reset_pswd',
    signal: AbortSignal,
  ): Promise<Delivery> {
    if (
      !validUuid(uuid) ||
      !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      token.length !== 43 ||
      Buffer.from(token, 'base64url').toString('base64url') !== token ||
      !['verify_mc', 'reset_pswd'].includes(purpose)
    )
      throw new RconFailure('INPUT');
    try {
      if (!(await this.online(uuid, signal)) || !(await this.policy(true))) return 'unavailable';
      signal.throwIfAborted();
    } catch {
      return 'unavailable';
    }
    const message = JSON.stringify({
      text:
        purpose === 'verify_mc'
          ? 'REP: Click to verify your Minecraft account'
          : 'REP: Click to reset your website password',
      color: 'blue',
      italic: true,
      underlined: true,
      click_event: { action: 'open_url', url: `${this.origin}/${purpose}#${token}` },
    });
    try {
      const response = await this.rcon.command(
        `execute as ${uuid} if entity @s[type=minecraft:player] run tellraw @s ${message}`,
        signal,
      );
      // Vanilla returns empty feedback both on successful tellraw and when the
      // recipient disconnects before execute. Accepted = command exchange, NOT receipt.
      return response === '' ? 'accepted' : 'uncertain';
    } catch {
      return 'uncertain';
    }
  }
}
