import { z } from 'zod';
import { userSummarySchema } from './auth.js';

export const domainIdSchema = z.number().int().min(1).max(4294967295);
export const identifierSchema = z
  .string()
  .min(1)
  .max(32)
  .refine((s) => !/[^a-z0-9_-]/.test(s));
export const colorSchema = z.enum([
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
]);
const displayName = z
  .string()
  .min(1)
  .refine((s) => [...s].length <= 80 && s.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(s))
  .nullable();
export const nationCreateSchema = z
  .object({
    identifier: identifierSchema,
    displayName: displayName.optional(),
    color: colorSchema,
    inviteOnly: z.boolean(),
  })
  .strict();
export const nationUpdateSchema = z
  .object({
    displayName: displayName.optional(),
    color: colorSchema.optional(),
    inviteOnly: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0);
export const leaderSchema = z.object({ userId: domainIdSchema }).strict();
export const minecraftUsernameSchema = z
  .string()
  .min(1)
  .max(16)
  .refine((s) => !/[^A-Za-z0-9_]/.test(s));
export const discordUsernameSchema = z
  .string()
  .min(2)
  .max(32)
  .refine((s) => !/[^a-z0-9_.]/.test(s) && !s.includes('..'));
export const discordIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,19}$/)
  .refine((s) => !/[^0-9]/.test(s) && BigInt(s) <= 18446744073709551615n);
export const minecraftChallengeSchema = z
  .object({ minecraftUsername: minecraftUsernameSchema })
  .strict();
export const discordChallengeSchema = z.object({ discordUsername: discordUsernameSchema }).strict();
export const challengeResponseSchema = z
  .object({ token: z.string().length(43), expiresAt: z.iso.datetime() })
  .strict();
export const linkedAccountSchema = z.object({ username: z.string() }).strict();
export const rosterMemberSchema = userSummarySchema
  .extend({ minecraftUsername: z.string().nullable(), discordUsername: z.string().nullable() })
  .strict();
export const syncStatusSchema = z.enum(['disabled', 'observe', 'pending', 'degraded', 'unknown']);
export const nationSchema = z
  .object({
    id: domainIdSchema,
    identifier: identifierSchema,
    displayName: z.string(),
    color: colorSchema,
    inviteOnly: z.boolean(),
    leaderId: domainIdSchema,
    members: z.array(rosterMemberSchema),
    sync: z.object({ minecraft: syncStatusSchema, discord: syncStatusSchema }).strict(),
  })
  .strict();
export const nationDetailSchema = nationSchema
  .extend({ requests: z.array(userSummarySchema) })
  .strict();
export const nationListSchema = z
  .object({
    data: z.array(nationSchema),
    meta: z
      .object({
        page: z.number().int().positive(),
        limit: z.number().int().positive(),
        hasMore: z.boolean(),
      })
      .strict(),
  })
  .strict();
export const integrationStatusSchema = z
  .object({
    service: z.enum(['discord', 'minecraft', 'firewall']),
    mode: z.enum(['disabled', 'observe', 'managed']),
    desiredRevision: z.string(),
    appliedRevision: z.string().nullable(),
    observedAt: z.iso.datetime().nullable(),
    status: syncStatusSchema,
    scope: z.literal('global'),
  })
  .strict();
export const syncResponseSchema = z.array(integrationStatusSchema);
export type NationCreate = z.infer<typeof nationCreateSchema>;
export type NationUpdate = z.infer<typeof nationUpdateSchema>;
