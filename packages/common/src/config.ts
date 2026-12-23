import { readFileSync } from 'node:fs';
import { z } from 'zod';

export class ConfigError extends Error {
  constructor(public readonly field: string) {
    super(`Invalid or missing configuration: ${field}`);
  }
}

const baseSchema = z.object({
  REP_MODE: z.enum(['development', 'test']),
  REP_RELEASE: z.string().regex(/^[A-Za-z0-9._+-]{1,64}$/),
  PORT: z.coerce.number().int().min(1).max(65535),
});

// Phase 1 explicitly rejects production. Later phases add validated real adapters.
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = baseSchema.safeParse(env);
  if (!parsed.success) throw new ConfigError(String(parsed.error.issues[0]?.path[0] ?? 'config'));
  return { mode: parsed.data.REP_MODE, release: parsed.data.REP_RELEASE, port: parsed.data.PORT };
}

export function loadSecret(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const direct = env[name];
  const file = env[`${name}_FILE`];
  if ((direct !== undefined) === (file !== undefined)) throw new ConfigError(name);
  let value: string;
  try {
    value = file !== undefined ? readFileSync(file, 'utf8').trimEnd() : (direct ?? '');
  } catch {
    throw new ConfigError(name);
  }
  if (!/^[0-9a-f]{64}$/.test(value)) throw new ConfigError(name);
  return value;
}
