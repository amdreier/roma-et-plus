import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { RconClient } from '../../packages/integrations/dist/minecraft/rcon.js';
import {
  VanillaMinecraft,
  parsePlayers,
} from '../../packages/integrations/dist/minecraft/vanilla.js';
const password = 'a'.repeat(64),
  uuid = '12345678-1234-1234-1234-123456789abc';
function frame(id, type, body) {
  const payload = Buffer.from(body);
  const b = Buffer.alloc(payload.length + 14);
  b.writeInt32LE(payload.length + 10);
  b.writeInt32LE(id, 4);
  b.writeInt32LE(type, 8);
  payload.copy(b, 12);
  return b;
}
async function withServer(handle, fn) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const n = buf.readInt32LE();
        if (buf.length < n + 4) return;
        const f = buf.subarray(4, n + 4);
        buf = buf.subarray(n + 4);
        handle(socket, f.readInt32LE(), f.readInt32LE(4), f.subarray(8, -2).toString());
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await fn(
      new RconClient({
        host: '127.0.0.1',
        port: server.address().port,
        password,
        timeoutMs: 500,
        concurrency: 1,
      }),
    );
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}
test('RCON fragmented auth, coalesced multi-packet response and ordered fence', async () => {
  const expected = 'A'.repeat(4096) + '🟦' + 'B'.repeat(4096);
  const bytes = Buffer.from(expected);
  await withServer(
    (s, id, type, body) => {
      if (type === 3) {
        assert.equal(body, password);
        const f = frame(id, 2, '');
        s.write(f.subarray(0, 3));
        setTimeout(() => {
          if (!s.destroyed) s.write(f.subarray(3));
        }, 10);
      } else if (type === 2) {
        assert.equal(body, 'list');
        s.write(
          Buffer.concat([
            frame(id, 0, bytes.subarray(0, 4098)),
            frame(id, 0, bytes.subarray(4098)),
          ]),
        );
      } else {
        assert.equal(type, 200);
        s.write(frame(id, 0, 'Unknown request c8'));
      }
    },
    async (client) => assert.equal(await client.command('list'), expected),
  );
});
test('RCON auth rejection does not send a command', async () => {
  await withServer(
    (s, _id, type) => {
      assert.equal(type, 3);
      s.write(frame(-1, 2, ''));
    },
    async (c) => await assert.rejects(c.command('list'), { code: 'AUTH', possiblyExecuted: false }),
  );
});
test('RCON incomplete response cannot pass for complete; busy, deadline, abort and bad input', async () => {
  await withServer(
    (s, id, type) => {
      if (type === 3) s.write(frame(id, 2, ''));
      else if (type === 2) s.write(frame(id, 0, 'partial'));
    },
    async (c) => {
      const first = c.command('list');
      await assert.rejects(c.command('list'), { code: 'BUSY' });
      await assert.rejects(first, { code: 'DEADLINE', possiblyExecuted: true });
      const control = new AbortController();
      const next = c.command('list', control.signal);
      control.abort();
      await assert.rejects(next, { code: 'CANCELLED' });
      await assert.rejects(c.command('list\nstop'), { code: 'INPUT' });
    },
  );
});
test('RCON rejects wrong response ID and bounds malformed frames', async () => {
  await withServer(
    (s, id, type) => {
      if (type === 3) s.write(frame(id, 2, ''));
      else s.write(frame(99, 0, 'secret synthetic'));
    },
    async (c) =>
      await assert.rejects(c.command('list'), { code: 'PROTOCOL', possiblyExecuted: true }),
  );
  await withServer(
    (s) => {
      const b = Buffer.alloc(4);
      b.writeInt32LE(100000000);
      s.write(b);
    },
    async (c) =>
      await assert.rejects(c.command('list'), { code: 'PROTOCOL', possiblyExecuted: false }),
  );
});
test('strict UUID parser and private delivery policy', async () => {
  const output = `There are 1 of a max of 20 players online: LabPlayer (${uuid})`;
  assert.deepEqual(parsePlayers(output), [{ uuid, username: 'LabPlayer' }]);
  assert.deepEqual(parsePlayers('There are 0 of a max of 20 players online: '), []);
  assert.throws(() => parsePlayers(output.replace('1 of', '2 of')));
  assert.throws(() => parsePlayers(output + '\nunknown'));
  let mode = 'disabled',
    online = true;
  const commands = [];
  const mc = new VanillaMinecraft(
    {
      async command(command) {
        commands.push(command);
        return command === 'list uuids'
          ? online
            ? output
            : 'There are 0 of a max of 20 players online: '
          : '';
      },
    },
    'https://localhost:8443',
    async (mutation) => mode === 'managed' || (!mutation && mode === 'observe'),
  );
  const token = randomBytes(32).toString('base64url'),
    signal = new AbortController().signal;
  assert.equal((await mc.status()).status, 'unknown');
  assert.equal(commands.length, 0);
  mode = 'observe';
  assert.equal((await mc.status()).status, 'online');
  assert.equal(await mc.deliver(uuid, token, 'verify_mc', signal), 'unavailable');
  assert.ok(commands.every((c) => c === 'list uuids'));
  mode = 'managed';
  assert.deepEqual(await mc.resolveOnline('labplayer', signal), { uuid, username: 'LabPlayer' });
  assert.equal(await mc.deliver(uuid, token, 'reset_pswd', signal), 'accepted');
  const command = commands.at(-1);
  assert.ok(
    command.startsWith(`execute as ${uuid} if entity @s[type=minecraft:player] run tellraw @s `),
  );
  assert.equal(
    JSON.parse(command.slice(command.indexOf('{'))).click_event.url,
    `https://localhost:8443/reset_pswd#${token}`,
  );
  const component = JSON.parse(command.slice(command.indexOf('{')));
  assert.equal(component.color, 'blue');
  assert.equal(component.italic, true);
  assert.equal(component.underlined, true);
  online = false;
  assert.equal(await mc.deliver(uuid, token, 'verify_mc', signal), 'unavailable');
  assert.equal(commands.at(-1), 'list uuids');
});
