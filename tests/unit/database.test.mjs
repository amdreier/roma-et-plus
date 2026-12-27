import { describe, expect, it } from 'vitest';
import {
  binaryToUuid,
  ipv4ToBinary,
  loadDatabaseConfig,
  migrationStatements,
  sqlUtcToIso,
  uint64String,
  uuidToBinary,
} from '@rep/database';

describe('database boundary values', () => {
  it('preserves UUID bytes and rejects malformed identifiers', () => {
    const uuid = '00000000-0000-4000-8000-000000000001';
    expect(binaryToUuid(uuidToBinary(uuid))).toBe(uuid);
    expect(() => uuidToBinary('bad')).toThrow();
    expect(() => binaryToUuid(Buffer.alloc(15))).toThrow();
  });
  it('preserves unsigned BIGINT as decimal text', () => {
    expect(uint64String('18446744073709551615')).toBe('18446744073709551615');
    for (const value of [0, '01', '-1', '18446744073709551616'])
      expect(() => uint64String(value)).toThrow();
  });
  it('encodes IPv4 and only truncates timestamp precision at API boundary', () => {
    expect(ipv4ToBinary('203.0.113.9')).toEqual(Buffer.from([203, 0, 113, 9]));
    expect(() => ipv4ToBinary('::1')).toThrow();
    expect(sqlUtcToIso('2026-12-27 13:00:00.123456')).toBe('2026-12-27T13:00:00.123Z');
    expect(() => sqlUtcToIso('2026-02-31 13:00:00.123456')).toThrow();
  });
  it('uses explicit migration boundaries', () => {
    expect(migrationStatements("SELECT 'a;b';\n-- rep:statement\nSELECT 2;")).toHaveLength(2);
    expect(() => migrationStatements('SELECT 1')).toThrow();
  });
  it('refuses missing secrets and production mode', () => {
    const env = {
      REP_MODE: 'test',
      REP_DB_HOST: 'mysql',
      REP_DB_NAME: 'repphase2test',
      REP_DB_USER: 'rep_backend',
      REP_DB_PASSWORD: 'a'.repeat(64),
    };
    expect(loadDatabaseConfig(env).connectionLimit).toBe(4);
    expect(() => loadDatabaseConfig({ ...env, REP_MODE: 'production' })).toThrow();
    expect(() => loadDatabaseConfig({ ...env, REP_DB_PASSWORD: '' })).toThrow();
    expect(() => loadDatabaseConfig({ ...env, REP_DB_PORT: '0' })).toThrow();
  });
  it('restricts public key retrieval to the isolated database lab', () => {
    const env = {
      REP_MODE: 'test',
      REP_DB_HOST: 'mysql',
      REP_DB_NAME: 'repphase2test',
      REP_DB_USER: 'rep_backend',
      REP_DB_PASSWORD: 'a'.repeat(64),
    };

    expect(loadDatabaseConfig(env).allowPublicKeyRetrieval).toBe(false);

    const enabled = {
      ...env,
      REP_DB_ALLOW_LAB_PUBLIC_KEY_RETRIEVAL: 'true',
    };

    expect(loadDatabaseConfig(enabled).allowPublicKeyRetrieval).toBe(true);

    for (const override of [
      { REP_MODE: 'development' },
      { REP_DB_HOST: 'other-host' },
      { REP_DB_NAME: 'production' },
      { REP_DB_PORT: '3307' },
      { REP_DB_USER: 'root' },
    ]) {
      expect(() => loadDatabaseConfig({ ...enabled, ...override })).toThrow();
    }
  });
});

describe('transaction outcome handling', () => {
  const fake = (commit, rollback = async () => {}) => ({
    query: async () => [],
    beginTransaction: async () => {},
    commit,
    rollback,
    destroy: () => {},
    release: () => {},
  });
  it('never retries a possibly committed transaction', async () => {
    const { transaction, CommitOutcomeUnknown } = await import('@rep/database');
    let work = 0,
      destroyed = 0,
      rolledBack = 0,
      checkedOut = 0;
    const connection = fake(
      async () => {
        throw new Error('lost commit response');
      },
      async () => {
        rolledBack++;
      },
    );
    connection.destroy = () => {
      destroyed++;
    };
    await expect(
      transaction(
        {
          getConnection: async () => {
            checkedOut++;
            return connection;
          },
        },
        async () => {
          work++;
        },
      ),
    ).rejects.toBeInstanceOf(CommitOutcomeUnknown);
    expect([work, destroyed, rolledBack, checkedOut]).toEqual([1, 1, 0, 1]);
  });
  it('retries only complete rolled-back lock failures, at most three attempts', async () => {
    const { transaction } = await import('@rep/database');
    let work = 0,
      rollbacks = 0;
    const connection = fake(
      async () => {},
      async () => {
        rollbacks++;
      },
    );
    const pool = { getConnection: async () => connection };
    await expect(
      transaction(pool, async () => {
        work++;
        throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
      }),
    ).rejects.toThrow('deadlock');
    expect([work, rollbacks]).toEqual([3, 3]);
  });
});
