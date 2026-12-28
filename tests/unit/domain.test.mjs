import { describe, expect, it } from 'vitest';
import {
  nationCreateSchema,
  nationUpdateSchema,
  discordUsernameSchema,
  discordIdSchema,
  minecraftUsernameSchema,
  domainIdSchema,
  nationDetailSchema,
} from '@rep/contracts';

describe('domain boundary contracts', () => {
  const input = { identifier: 'lab_nation', color: 'dark_red', inviteOnly: true };
  it('accepts canonical identifiers and nullable names, rejects ambiguous inputs', () => {
    expect(nationCreateSchema.safeParse(input).success).toBe(true);
    for (const identifier of ['UPSR', 'a\n', 'a b', 'a'.repeat(33), '', 'a;delete'])
      expect(nationCreateSchema.safeParse({ ...input, identifier }).success).toBe(false);
    for (const displayName of ['', '  ', 'a\n', 'a'.repeat(81), '\ud800'])
      expect(nationCreateSchema.safeParse({ ...input, displayName }).success).toBe(false);
    expect(nationCreateSchema.safeParse({ ...input, displayName: '😀'.repeat(80) }).success).toBe(
      true,
    );
    expect(nationUpdateSchema.safeParse({ displayName: null }).success).toBe(true);
    for (const patch of [
      {},
      { identifier: 'new' },
      { color: '#ffffff' },
      { inviteOnly: 1 },
      { leaderId: 1 },
    ])
      expect(nationUpdateSchema.safeParse(patch).success).toBe(false);
    expect(nationCreateSchema.safeParse({ ...input, userId: 3 }).success).toBe(false);
  });
  it('enforces canonical external identity and numeric ID shapes', () => {
    expect(minecraftUsernameSchema.safeParse('Test_Player').success).toBe(true);
    expect(discordUsernameSchema.safeParse('test.player').success).toBe(true);
    for (const s of ['Test', 'test..player', 'test#1234', 'test\n'])
      expect(discordUsernameSchema.safeParse(s).success).toBe(false);
    for (const s of ['0', '01', '18446744073709551616', '1\n', 'a'])
      expect(discordIdSchema.safeParse(s).success).toBe(false);
    expect(discordIdSchema.safeParse('18446744073709551615').success).toBe(true);
    for (const n of [0, -1, 1.5, 4294967296, '1'])
      expect(domainIdSchema.safeParse(n).success).toBe(false);
  });
  it('rejects private identifiers from roster output', () => {
    const n = {
      id: 1,
      identifier: 'a',
      displayName: 'a',
      color: 'red',
      inviteOnly: false,
      leaderId: 1,
      members: [{ id: 1, username: 'a', minecraftUsername: null, discordUsername: null }],
      requests: [],
      sync: { minecraft: 'disabled', discord: 'disabled' },
    };
    expect(nationDetailSchema.safeParse(n).success).toBe(true);
    expect(
      nationDetailSchema.safeParse({ ...n, members: [{ ...n.members[0], uuid: 'private' }] })
        .success,
    ).toBe(false);
  });
});
