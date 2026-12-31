import type { ServerStatus } from '@rep/contracts';

// Read-only foundation ports; mutation interfaces are added with their domain use cases.
export interface MinecraftStatusPort {
  status(): Promise<ServerStatus>;
}
export interface DiscordStatusPort {
  available(): Promise<boolean>;
}
export interface FirewallStatusPort {
  available(): Promise<boolean>;
}
export interface IntegrationPorts {
  minecraft: MinecraftStatusPort;
  discord: DiscordStatusPort;
  firewall: FirewallStatusPort;
}
export function createMockIntegrations(clock = () => new Date()): IntegrationPorts {
  return {
    minecraft: {
      async status() {
        return { status: 'unknown', observedAt: clock().toISOString() };
      },
    },
    discord: {
      async available() {
        return false;
      },
    },
    firewall: {
      async available() {
        return false;
      },
    },
  };
}
export * from './minecraft/rcon.js';
export * from './minecraft/vanilla.js';
export * from './discord/rest.js';
export {
  DiscordProvisioner,
  initialOverwrites,
  auditCandidate,
  verifyInitial,
  marker,
  reason,
} from './discord/provision.js';
export type { Intent, Kind } from './discord/provision.js';
