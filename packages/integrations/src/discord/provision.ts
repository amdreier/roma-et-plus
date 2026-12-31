import { bits, DiscordFailure, DiscordRest, object, objects, snowflake } from './rest.js';
import type { JsonObject } from './rest.js';
export type Kind = 'role' | 'text' | 'voice';
export type Boundary = {
  signal: AbortSignal;
  beforeRead: () => Promise<void>;
  beforeMutation: () => Promise<void>;
};
export type Intent = { nonce: string; kind: Kind };
const VIEW = 1n << 10n,
  HISTORY = 1n << 16n,
  CONNECT = 1n << 20n,
  CHANNELS = 1n << 4n,
  ROLES = 1n << 28n,
  AUDIT = 1n << 7n,
  ADMIN = 1n << 3n;
const required = VIEW | HISTORY | CONNECT | CHANNELS | ROLES | AUDIT;
export function marker(intent: Intent): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(intent.nonce) ||
    !['role', 'text', 'voice'].includes(intent.kind)
  )
    throw new DiscordFailure('DISCORD_INVALID_INTENT');
  return 'rep-lab-' + intent.nonce;
}
export const reason = (i: Intent): string => 'REP intent ' + i.nonce;
export function initialOverwrites(guild: string, bot: string, kind: Kind): JsonObject[] {
  if (kind === 'role') throw new DiscordFailure('DISCORD_INVALID_INTENT');
  return [
    {
      id: snowflake(guild),
      type: 0,
      allow: '0',
      deny: String(VIEW | (kind === 'voice' ? CONNECT : 0n)),
    },
    {
      id: snowflake(bot),
      type: 1,
      allow: String(VIEW | CHANNELS | (kind === 'voice' ? CONNECT : HISTORY)),
      deny: '0',
    },
  ];
}
function normalizedOverwrites(value: unknown): string[] {
  return objects(value, 100)
    .map((o) => {
      if (o.type !== 0 && o.type !== 1) throw new DiscordFailure('DISCORD_INVALID_OVERWRITE');
      return `${snowflake(o.id)}:${o.type}:${bits(o.allow)}:${bits(o.deny)}`;
    })
    .sort();
}
export function auditCandidate(entries: unknown, intent: Intent, bot: string): string | null {
  const rows = objects(entries, 100);
  // A full page cannot prove completeness in this small lab; stop rather than guess.
  if (rows.length === 100) throw new DiscordFailure('DISCORD_AUDIT_INCOMPLETE');
  const matches = rows.filter(
    (e) =>
      e.reason === reason(intent) &&
      e.user_id === bot &&
      e.action_type === (intent.kind === 'role' ? 30 : 10),
  );
  if (matches.length > 1) throw new DiscordFailure('DISCORD_AMBIGUOUS_INTENT');
  return matches[0] ? snowflake(matches[0].target_id) : null;
}
export function verifyInitial(
  resource: JsonObject,
  intent: Intent,
  guild: string,
  category: string,
  bot: string,
  highestRole: number,
  highestRoleId?: string,
): string {
  const id = snowflake(resource.id);
  if (resource.name !== marker(intent)) throw new DiscordFailure('DISCORD_INITIAL_MISMATCH');
  if (intent.kind === 'role') {
    if (
      id === guild ||
      resource.managed !== false ||
      resource.mentionable !== false ||
      resource.hoist !== false ||
      bits(resource.permissions) !== 0n ||
      typeof resource.position !== 'number' ||
      !Number.isInteger(resource.position)
    )
      throw new DiscordFailure('DISCORD_INITIAL_MISMATCH');
    if (
      resource.position > highestRole ||
      (resource.position === highestRole &&
        (highestRoleId === undefined || BigInt(id) <= BigInt(snowflake(highestRoleId))))
    ) {
      throw new DiscordFailure('DISCORD_ROLE_HIERARCHY');
    }
  } else if (
    resource.guild_id !== guild ||
    resource.parent_id !== category ||
    resource.type !== (intent.kind === 'text' ? 0 : 2) ||
    JSON.stringify(normalizedOverwrites(resource.permission_overwrites)) !==
      JSON.stringify(normalizedOverwrites(initialOverwrites(guild, bot, intent.kind)))
  )
    throw new DiscordFailure('DISCORD_INITIAL_MISMATCH');
  return id;
}

/** Deliberately lab-only: exactly one guild, explicit category, no member grants. */
export class DiscordProvisioner {
  #bot: string | null = null;
  constructor(
    readonly rest: DiscordRest,
    readonly guild: string,
    readonly category: string,
    readonly boundary: Boundary,
  ) {
    snowflake(guild);
    snowflake(category);
  }
  private async get(path: string): Promise<unknown> {
    return this.rest.request(
      'GET',
      path,
      this.boundary.signal,
      undefined,
      undefined,
      this.boundary.beforeRead,
    );
  }
  private get bot(): string {
    if (!this.#bot) throw new DiscordFailure('DISCORD_PREFLIGHT_REQUIRED');
    return this.#bot;
  }
  async preflight(): Promise<void> {
    this.#bot = null;
    const me = object(await this.get('/users/@me'));
    const bot = snowflake(me.id);
    const guilds = objects(await this.get('/users/@me/guilds?limit=2'), 2);
    if (me.bot !== true || guilds.length !== 1 || guilds[0]?.id !== this.guild)
      throw new DiscordFailure('DISCORD_WRONG_GUILD');
    const guild = object(await this.get(`/guilds/${this.guild}`));
    if (guild.id !== this.guild || guild.owner_id === bot)
      throw new DiscordFailure('DISCORD_WRONG_GUILD');
    const roles = objects(await this.get(`/guilds/${this.guild}/roles`), 250);
    const member = object(await this.get(`/guilds/${this.guild}/members/${bot}`));
    if (object(member.user).id !== bot || !Array.isArray(member.roles))
      throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
    const ids = new Set(member.roles.map(snowflake));
    ids.add(this.guild);
    let permissions = 0n,
      highest = 0;
    for (const id of ids) {
      const role = roles.find((r) => r.id === id);
      if (!role || typeof role.position !== 'number' || !Number.isInteger(role.position))
        throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
      permissions |= bits(role.permissions);
      highest = Math.max(highest, role.position);
    }
    if (permissions & ADMIN || (permissions & required) !== required || highest < 1)
      throw new DiscordFailure('DISCORD_BOT_PERMISSIONS');
    const cat = object(await this.get(`/channels/${this.category}`));
    if (cat.guild_id !== this.guild || cat.type !== 4)
      throw new DiscordFailure('DISCORD_WRONG_CATEGORY');
    const overwrites = objects(cat.permission_overwrites, 100);
    const everyone = overwrites.find((o) => o.type === 0 && o.id === this.guild);
    if (everyone) permissions = (permissions & ~bits(everyone.deny)) | bits(everyone.allow);
    let deny = 0n,
      allow = 0n;
    for (const o of overwrites)
      if (o.type === 0 && o.id !== this.guild && ids.has(snowflake(o.id))) {
        deny |= bits(o.deny);
        allow |= bits(o.allow);
      }
    permissions = (permissions & ~deny) | allow;
    const specific = overwrites.find((o) => o.type === 1 && o.id === bot);
    if (specific) permissions = (permissions & ~bits(specific.deny)) | bits(specific.allow);
    if ((permissions & (VIEW | CHANNELS | ROLES)) !== (VIEW | CHANNELS | ROLES))
      throw new DiscordFailure('DISCORD_CATEGORY_PERMISSIONS');
    this.#bot = bot;
  }
  async create(intent: Intent): Promise<string> {
    const bot = this.bot;
    const body =
      intent.kind === 'role'
        ? { name: marker(intent), permissions: '0', hoist: false, mentionable: false }
        : {
            name: marker(intent),
            type: intent.kind === 'text' ? 0 : 2,
            parent_id: this.category,
            permission_overwrites: initialOverwrites(this.guild, bot, intent.kind),
          };
    const result = object(
      await this.rest.request(
        'POST',
        `/guilds/${this.guild}/${intent.kind === 'role' ? 'roles' : 'channels'}`,
        this.boundary.signal,
        body,
        reason(intent),
        this.boundary.beforeMutation,
      ),
    );
    // Returned ID is evidence of creation even if a subsequent read fails.
    return snowflake(result.id);
  }
  async verify(intent: Intent, id: string): Promise<void> {
    let resource: JsonObject | undefined;
    let highest = 0;
    let highestRoleId = this.guild;
    if (intent.kind === 'role') {
      // Role creation can shift the bot's position. Use current hierarchy,
      // not the position observed before the POST.
      const member = object(await this.get(`/guilds/${this.guild}/members/${this.bot}`));
      if (object(member.user).id !== this.bot || !Array.isArray(member.roles))
        throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
      const roles = objects(await this.get(`/guilds/${this.guild}/roles`), 250);
      const ids = new Set(member.roles.map(snowflake));
      ids.add(this.guild);
      let permissions = 0n;
      for (const rid of ids) {
        const role = roles.find((r) => r.id === rid);
        if (!role || typeof role.position !== 'number' || !Number.isInteger(role.position))
          throw new DiscordFailure('DISCORD_INVALID_RESPONSE');
        if (
          role.position > highest ||
          (role.position === highest && BigInt(rid) < BigInt(highestRoleId))
        ) {
          highest = role.position;
          highestRoleId = rid;
        }
        permissions |= bits(role.permissions);
      }
      if (permissions & ADMIN || (permissions & required) !== required)
        throw new DiscordFailure('DISCORD_BOT_PERMISSIONS');
      resource = roles.find((r) => r.id === id);
    } else resource = object(await this.get(`/channels/${snowflake(id)}`));
    if (
      !resource ||
      verifyInitial(
        resource,
        intent,
        this.guild,
        this.category,
        this.bot,
        highest,
        highestRoleId,
      ) !== id
    )
      throw new DiscordFailure('DISCORD_INITIAL_MISMATCH');
  }
  async recover(intent: Intent): Promise<string | null> {
    const action = intent.kind === 'role' ? 30 : 10;
    const audit = object(
      await this.get(
        `/guilds/${this.guild}/audit-logs?user_id=${this.bot}&action_type=${action}&limit=100`,
      ),
    );
    const candidate = auditCandidate(audit.audit_log_entries, intent, this.bot);
    if (candidate) await this.verify(intent, candidate);
    return candidate;
  }
}
