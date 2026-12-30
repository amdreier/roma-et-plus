import type { Pool, RowDataPacket } from 'mysql2/promise';
import { checkout } from '@rep/database';
import { createMockIntegrations, RconClient, VanillaMinecraft } from '@rep/integrations';
import { loadSecret } from '@rep/common';
import type { RecoveryPort } from './auth/service.js';
import type { MinecraftLinkPort } from './domain/service.js';
export function labMinecraft(pool: Pool): {
  status: ReturnType<typeof createMockIntegrations>['minecraft'];
  recovery?: RecoveryPort;
  link?: MinecraftLinkPort;
} {
  if (process.env.REP_MC_LAB !== '1') return { status: createMockIntegrations().minecraft };
  if (
    process.env.REP_MODE !== 'test' ||
    process.env.REP_MC_HOST !== 'minecraft' ||
    process.env.REP_MC_ORIGIN !== 'https://localhost:8443'
  )
    throw new Error('Invalid Minecraft lab configuration');
  const policy = async (mutation: boolean) => {
    const c = await checkout(pool);
    try {
      const [rows] = await c.query<RowDataPacket[]>(
        "SELECT mode FROM integration_targets WHERE service='minecraft'",
      );
      return (
        rows.length === 1 &&
        (rows[0]?.mode === 'managed' || (!mutation && rows[0]?.mode === 'observe'))
      );
    } finally {
      c.release();
    }
  };
  const mc = new VanillaMinecraft(
    new RconClient({
      host: 'minecraft',
      port: 25575,
      password: loadSecret('REP_MC_RCON_PASSWORD'),
    }),
    'https://localhost:8443',
    policy,
  );
  return {
    status: mc,
    recovery: {
      async online(uuid, signal) {
        return (await policy(true)) && (await mc.online(uuid, signal));
      },
      async deliver(uuid, token, signal) {
        if ((await mc.deliver(uuid, token, 'reset_pswd', signal)) !== 'accepted')
          throw new Error('Private delivery not confirmed');
      },
    },
    link: {
      async resolveOnline(username, signal) {
        return (await policy(true)) ? mc.resolveOnline(username, signal) : null;
      },
      deliver: (uuid, token, signal) => mc.deliver(uuid, token, 'verify_mc', signal),
    },
  };
}
