import { z } from 'zod';

export const API_VERSION = '1';
export const serverStatusSchema = z
  .object({
    status: z.enum(['online', 'offline', 'unknown']),
    observedAt: z.iso.datetime(),
    playerCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export type ServerStatus = z.infer<typeof serverStatusSchema>;
export const serverStatusResponseSchema = z.object({ data: serverStatusSchema }).strict();
export const errorResponseSchema = z
  .object({
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        requestId: z.string(),
        fields: z.record(z.string(), z.string()).optional(),
      })
      .strict(),
  })
  .strict();
export * from './auth.js';
export * from './domain.js';
