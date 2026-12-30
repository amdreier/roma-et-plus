import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseScoreboard, readScoreboard } from '../../apps/worker/dist/reconcile/scoreboard.js';
import {
  project,
  planTeams,
  matchesTeams,
  preservesUnmanaged,
} from '../../apps/worker/dist/reconcile/minecraft-plan.js';
import { freshScoreboard } from '../../apps/worker/dist/reconcile/minecraft.js';
const int = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
// Fixture builder intentionally encodes Java modified UTF-8 rather than standard UTF-8.
function utf(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    if (n > 0 && n < 128) bytes.push(n);
    else if (n < 2048) bytes.push(192 | (n >> 6), 128 | (n & 63));
    else bytes.push(224 | (n >> 12), 128 | ((n >> 6) & 63), 128 | (n & 63));
  }
  const b = Buffer.alloc(2);
  b.writeUInt16BE(bytes.length);
  return Buffer.concat([b, Buffer.from(bytes)]);
}
const named = (t, k, p) => Buffer.concat([Buffer.from([t]), utf(k), p]);
const text = (k, v) => named(8, k, utf(v));
const compound = (...items) => Buffer.concat([...items, Buffer.from([0])]);
const list = (k, type, items) =>
  named(9, k, Buffer.concat([Buffer.from([type]), int(items.length), ...items]));
function fixture(teams = [], objectives = [], version = 5023) {
  return gzipSync(
    named(
      10,
      '',
      compound(
        named(3, 'DataVersion', int(version)),
        named(
          10,
          'data',
          compound(
            list(
              'Teams',
              10,
              teams.map((t) =>
                compound(
                  text('Name', t.id),
                  ...(t.display === undefined ? [] : [text('DisplayName', t.display)]),
                  ...(t.color ? [text('TeamColor', t.color)] : []),
                  list('Players', 8, (t.members ?? []).map(utf)),
                  ...(t.friendlyFire === false
                    ? [named(1, 'AllowFriendlyFire', Buffer.from([0]))]
                    : []),
                ),
              ),
            ),
            list(
              'Objectives',
              10,
              objectives.map((id) => compound(text('Name', id))),
            ),
          ),
        ),
      ),
    ),
  );
}
const a = '12345678-1234-1234-1234-123456789abc',
  b = '22345678-1234-1234-1234-123456789abc';
const desired = {
  nations: [{ id: 'red', display: 'Red 🟦', color: 'dark_red' }],
  linked: [
    { userId: 1, uuid: a, username: 'OldName', nation: 'red' },
    { userId: 2, uuid: b, username: 'Offline', nation: 'red' },
  ],
};
test('canonical NBT identity, modified UTF-8, default fields and unmanaged properties', () => {
  const result = parseScoreboard(
    fixture(
      [
        {
          id: 'red',
          display: 'Red 🟦',
          color: 'dark_red',
          members: ['Online', 'Offline'],
          friendlyFire: false,
        },
        { id: 'Other', members: [] },
      ],
      ['repv123'],
    ),
  );
  assert.deepEqual(
    result.teams.map((t) => t.id),
    ['Other', 'red'],
  );
  assert.equal(result.teams[0].display, 'Other');
  assert.equal(result.teams[0].color, 'reset');
  assert.equal(result.teams[1].display, 'Red 🟦');
  assert.deepEqual(result.teams[1].members, ['Offline', 'Online']);
  assert.match(result.teams[1].unmanaged, /AllowFriendlyFire/);
  assert.deepEqual(result.objectives, ['repv123']);
});
test('malformed, unsupported or ambiguous NBT rejected; absent lists supported', () => {
  assert.throws(() => parseScoreboard(Buffer.from('not NBT')));
  assert.throws(() => parseScoreboard(fixture([], [], 5022)));
  assert.throws(() => parseScoreboard(fixture([{ id: 'dup' }, { id: 'dup' }])));
  assert.throws(() =>
    parseScoreboard(
      fixture([
        { id: 'red', members: ['Same'] },
        { id: 'blue', members: ['Same'] },
      ]),
    ),
  );
  assert.deepEqual(
    parseScoreboard(
      gzipSync(
        named(10, '', compound(named(3, 'DataVersion', int(5023)), named(10, 'data', compound()))),
      ),
    ),
    { teams: [], objectives: [] },
  );
});
test('online UUID grants, offline verified names, obsolete IDs and literal membership cleanup', () => {
  const actual = parseScoreboard(
    fixture([
      {
        id: 'red',
        display: 'Old label',
        color: 'blue',
        members: ['OldName', '@a', a],
        friendlyFire: false,
      },
      { id: 'LegacyTeam', display: 'red' },
    ]),
  );
  const expected = project(desired, [{ uuid: a, username: 'Online' }]);
  assert.equal(expected.unresolved, 0);
  assert.deepEqual(expected.teams[0].members, ['Offline', 'Online']);
  const commands = planTeams(actual, expected).map((o) => o.command);
  assert.ok(commands.includes('team remove LegacyTeam'));
  assert.ok(commands.includes('team empty red'));
  assert.ok(commands.includes('team join red Offline'));
  assert.ok(
    commands.includes(`execute as ${a} if entity @s[type=minecraft:player] run team join red @s`),
  );
  assert.ok(!commands.some((c) => c === 'team leave @a' || c.includes('friendlyFire')));
  const after = parseScoreboard(
    fixture([
      {
        id: 'red',
        display: 'Red 🟦',
        color: 'dark_red',
        members: ['Offline', 'Online'],
        friendlyFire: false,
      },
    ]),
  );
  assert.ok(matchesTeams(after, expected));
  assert.ok(preservesUnmanaged(actual, after, expected));
  assert.deepEqual(planTeams(after, expected), []);
  assert.ok(
    !preservesUnmanaged(
      actual,
      parseScoreboard(
        fixture([
          { id: 'red', display: 'Red 🟦', color: 'dark_red', members: ['Offline', 'Online'] },
        ]),
      ),
      expected,
    ),
  );
  assert.throws(() => planTeams(parseScoreboard(fixture([{ id: 'invalid id' }])), expected));
});
test('cached name conflict fails closed; authenticated name overrides stale cached name', () => {
  const p = project(desired, [{ uuid: a, username: 'Offline' }]);
  assert.equal(p.unresolved, 1);
  assert.throws(() => planTeams(parseScoreboard(fixture()), p));
  assert.deepEqual(p.teams[0].members, ['Offline']);
  assert.ok(
    !matchesTeams(
      parseScoreboard(
        fixture([{ id: 'red', display: 'Red 🟦', color: 'dark_red', members: ['Offline'] }]),
      ),
      p,
    ),
  );
  const duplicate = { ...desired, linked: desired.linked.map((x) => ({ ...x, username: 'Same' })) };
  assert.equal(project(duplicate, []).unresolved, 2);
  const stale = { ...desired, linked: [desired.linked[0]] };
  assert.equal(project(stale, [{ uuid: b, username: 'OldName' }]).unresolved, 1);
});
test('freshness proof rejects stale file and checks removal, not just save feedback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rep-scoreboard-')),
    path = join(dir, 'scoreboard.dat');
  let objectives = [],
    save = true,
    marker = '',
    checks = 0;
  const teams = [{ id: 'red', members: ['Offline'], friendlyFire: false }];
  const port = {
    async command(cmd) {
      const parts = cmd.split(' ');
      if (cmd.startsWith('scoreboard objectives add ')) {
        marker = parts[3];
        objectives = [marker];
        return `Created new objective [${marker}]`;
      }
      if (cmd.startsWith('scoreboard objectives remove ')) {
        objectives = [];
        return `Removed objective [${marker}]`;
      }
      assert.equal(cmd, 'save-all flush');
      if (save) await writeFile(path, fixture(teams, objectives));
      return 'Saving the game (this may take a moment!)\nSaved the game';
    },
  };
  const boundary = {
    signal: new AbortController().signal,
    beforeRead: async () => {
      checks++;
    },
    beforeMutation: async () => {
      checks++;
    },
  };
  try {
    await writeFile(path, fixture(teams));
    const current = await freshScoreboard(port, path, boundary, () => {});
    assert.equal(current.teams[0].id, 'red');
    assert.deepEqual(current.objectives, []);
    assert.equal(checks, 6);
    save = false;
    await assert.rejects(
      freshScoreboard(port, path, boundary, () => {}),
      /Freshness marker missing/,
    );
    assert.deepEqual((await readScoreboard(path)).objectives, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
