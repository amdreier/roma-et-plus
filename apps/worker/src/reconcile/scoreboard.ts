import { gunzipSync } from 'node:zlib';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';

// Exact tested 26.3 representation. No generic NBT writer or filesystem mutation.
const MAX = 8 * 1024 * 1024;
const fail = (): never => {
  throw new Error('Invalid or unsupported scoreboard snapshot');
};
type Tag = { type: number; value: unknown };
type Compound = Map<string, Tag>;
// Java DataInput.readUTF uses modified UTF-8 (including surrogate pairs).
function modifiedUtf8(bytes: Buffer): string {
  let result = '';
  for (let i = 0; i < bytes.length;) {
    const a = bytes[i++]!;
    if (a >= 1 && a <= 127) {
      result += String.fromCharCode(a);
      continue;
    }
    const b = bytes[i++];
    if (b === undefined || (b & 192) !== 128) return fail();
    if ((a & 224) === 192) {
      const n = ((a & 31) << 6) | (b & 63);
      if (n !== 0 && n < 128) return fail();
      result += String.fromCharCode(n);
      continue;
    }
    const c = bytes[i++];
    if ((a & 240) !== 224 || c === undefined || (c & 192) !== 128) return fail();
    const n = ((a & 15) << 12) | ((b & 63) << 6) | (c & 63);
    if (n < 2048) return fail();
    result += String.fromCharCode(n);
  }
  if (/\p{Cs}/u.test(result)) return fail();
  return result;
}
function decode(bytes: Buffer): Compound {
  let pos = 0,
    nodes = 0;
  function take(n: number): Buffer {
    if (!Number.isSafeInteger(n) || n < 0 || pos + n > bytes.length) return fail();
    const b = bytes.subarray(pos, pos + n);
    pos += n;
    return b;
  }
  const u8 = () => take(1)[0]!;
  const length = () => take(4).readInt32BE();
  const string = () => modifiedUtf8(take(take(2).readUInt16BE()));
  function value(type: number, depth: number): Tag {
    if (++nodes > 200000 || depth > 48) return fail();
    let v: unknown;
    switch (type) {
      case 1:
        v = take(1).readInt8();
        break;
      case 2:
        v = take(2).readInt16BE();
        break;
      case 3:
        v = take(4).readInt32BE();
        break;
      case 4:
        v = take(8).readBigInt64BE().toString();
        break;
      case 5:
        v = take(4).readFloatBE();
        if (!Number.isFinite(v)) return fail();
        break;
      case 6:
        v = take(8).readDoubleBE();
        if (!Number.isFinite(v)) return fail();
        break;
      case 7:
        v = take(length()).toString('hex');
        break;
      case 8:
        v = string();
        break;
      case 9: {
        const t = u8(),
          n = length();
        if (n < 0 || n > 100000 || t > 12 || (t === 0 && n !== 0)) return fail();
        const list: Tag[] = [];
        for (let i = 0; i < n; i++) list.push(value(t, depth + 1));
        v = list;
        break;
      }
      case 10: {
        const map: Compound = new Map();
        for (;;) {
          const t = u8();
          if (t === 0) break;
          const key = string();
          if (map.has(key)) return fail();
          map.set(key, value(t, depth + 1));
        }
        v = map;
        break;
      }
      case 11:
        v = take(length() * 4).toString('hex');
        break;
      case 12:
        v = take(length() * 8).toString('hex');
        break;
      default:
        return fail();
    }
    return { type, value: v };
  }
  if (u8() !== 10 || string() !== '') return fail();
  const root = value(10, 0).value as Compound;
  if (pos !== bytes.length) return fail();
  return root;
}
function compound(t: Tag | undefined): Compound {
  if (t?.type !== 10) return fail();
  return t.value as Compound;
}
function str(t: Tag | undefined): string {
  if (t?.type !== 8) return fail();
  return t.value as string;
}
function list(t: Tag | undefined): Tag[] {
  if (t === undefined) return [];
  if (t.type !== 9) return fail();
  return t.value as Tag[];
}
// Preserve type information and compound keys independent of ordering for readback.
function canonical(t: Tag): unknown {
  if (t.type === 10)
    return [
      t.type,
      [...compound(t)]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    ];
  if (t.type === 9) return [t.type, list(t).map(canonical)];
  return [t.type, t.value];
}
export const COLORS = [
  'black',
  'dark_blue',
  'dark_green',
  'dark_aqua',
  'dark_red',
  'dark_purple',
  'gold',
  'gray',
  'dark_gray',
  'blue',
  'green',
  'aqua',
  'red',
  'light_purple',
  'yellow',
  'white',
];
export type Team = {
  id: string;
  display: string | null;
  color: string;
  members: string[];
  unmanaged: string;
};
export type Scoreboard = { teams: Team[]; objectives: string[] };
export function parseScoreboard(compressed: Buffer): Scoreboard {
  if (compressed.length > MAX) return fail();
  const root = decode(gunzipSync(compressed, { maxOutputLength: MAX }));
  if (root.get('DataVersion')?.type !== 3 || root.get('DataVersion')?.value !== 5023) return fail();
  const data = compound(root.get('data'));
  if (
    [...data.keys()].some(
      (k) => !['Teams', 'Objectives', 'PlayerScores', 'DisplaySlots'].includes(k),
    )
  )
    return fail();
  const seen = new Set<string>(),
    members = new Set<string>();
  const teams = list(data.get('Teams')).map((t) => {
    const m = compound(t),
      id = str(m.get('Name'));
    if (!id || seen.has(id)) return fail();
    seen.add(id);
    const label = m.get('DisplayName');
    // A plain component is typically saved as TAG_String. Also accept an exact
    // {text:...} compound, never flatten a styled or dynamic component.
    let display: string | null = label === undefined ? id : label.type === 8 ? str(label) : null;
    if (label?.type === 10 && compound(label).size === 1 && compound(label).get('text')?.type === 8)
      display = str(compound(label).get('text'));
    const color = m.has('TeamColor') ? str(m.get('TeamColor')) : 'reset';
    if (color !== 'reset' && !COLORS.includes(color)) return fail();
    const players = list(m.get('Players')).map(str);
    for (const p of players) {
      if (!p || members.has(p)) return fail();
      members.add(p);
    }
    const rest = new Map(
      [...m].filter(([k]) => !['Name', 'DisplayName', 'TeamColor', 'Players'].includes(k)),
    );
    return {
      id,
      display,
      color,
      members: players.sort(),
      unmanaged: JSON.stringify(canonical({ type: 10, value: rest })),
    };
  });
  const objectives = list(data.get('Objectives')).map((t) => str(compound(t).get('Name')));
  if (new Set(objectives).size !== objectives.length || objectives.some((s) => !s)) return fail();
  return {
    teams: teams.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    objectives: objectives.sort(),
  };
}
export async function readScoreboard(path: string): Promise<Scoreboard> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX) || before.size < 1n) return fail();
    const buffer = Buffer.alloc(Number(before.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const after = await handle.stat({ bigint: true });
    if (
      bytesRead !== buffer.length ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      return fail();
    return parseScoreboard(buffer);
  } finally {
    await handle.close();
  }
}
