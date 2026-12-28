import { z } from 'zod';

export const credentialsSchema = z
  .object({ username: z.string().min(1).max(32), password: z.string().max(512) })
  .strict();
export const resetPasswordSchema = z
  .object({ token: z.string().max(128), password: z.string().max(512) })
  .strict();
export const resetTokenSchema = z.object({ token: z.string().max(128) }).strict();
export const recoveryRequestSchema = z.object({ username: z.string().min(1).max(32) }).strict();
export const emptyBodySchema = z.object({}).strict();
const id = z.number().int().positive().max(4294967295);
export const userSummarySchema = z.object({ id, username: z.string() }).strict();
export const networkSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('pending'),
      expiresAt: z.iso.datetime(),
      revision: z
        .string()
        .regex(/^(0|[1-9][0-9]{0,19})$/)
        .optional(),
    })
    .strict(),
  z.object({ status: z.enum(['unknown', 'capacity-exhausted', 'not-authorized']) }).strict(),
]);
export const loginResponseSchema = z
  .object({
    sessionToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    expiresAt: z.iso.datetime(),
    user: userSummarySchema,
    network: networkSchema,
  })
  .strict();
export const meResponseSchema = userSummarySchema
  .extend({
    minecraftUsername: z.string().nullable(),
    discordUsername: z.string().nullable(),
    nationId: id.nullable(),
    stateId: id.nullable(),
    isLeader: z.boolean(),
    sessionExpiresAt: z.iso.datetime(),
  })
  .strict();
