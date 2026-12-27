import mysql from 'mysql2/promise';
import type { Connection, Pool, PoolConnection, ConnectionOptions } from 'mysql2/promise';
import { ConfigError, loadSecret } from '@rep/common';

export interface DatabaseConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  connectionLimit: number;
  allowPublicKeyRetrieval: boolean;
}

export function loadDatabaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
  // Production TLS/networking and secret provisioning are later deployment work.
  if (env.REP_MODE !== 'development' && env.REP_MODE !== 'test') {
    throw new ConfigError('REP_MODE');
  }
  const host = env.REP_DB_HOST ?? '';
  const database = env.REP_DB_NAME ?? '';
  const user = env.REP_DB_USER ?? '';
  const port = Number(env.REP_DB_PORT ?? '3306');
  const connectionLimit = Number(env.REP_DB_POOL_SIZE ?? '4');
  if (!/^[a-zA-Z0-9.:-]{1,253}$/.test(host)) throw new ConfigError('REP_DB_HOST');
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(database)) throw new ConfigError('REP_DB_NAME');
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(user)) throw new ConfigError('REP_DB_USER');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('REP_DB_PORT');
  if (!Number.isInteger(connectionLimit) || connectionLimit < 1 || connectionLimit > 16) {
    throw new ConfigError('REP_DB_POOL_SIZE');
  }
  const allowPublicKeyRetrieval = env.REP_DB_ALLOW_LAB_PUBLIC_KEY_RETRIEVAL === 'true';

  if (
    allowPublicKeyRetrieval &&
    (env.REP_MODE !== 'test' ||
      host !== 'mysql' ||
      port !== 3306 ||
      database !== 'repphase2test' ||
      !['rep_owner', 'rep_backend', 'rep_worker'].includes(user))
  ) {
    throw new ConfigError('REP_DB_ALLOW_LAB_PUBLIC_KEY_RETRIEVAL');
  }

  return {
    host,
    port,
    database,
    user,
    password: loadSecret('REP_DB_PASSWORD', env),
    connectionLimit,
    allowPublicKeyRetrieval,
  };
}

const options = (config: DatabaseConfig): ConnectionOptions => ({
  host: config.host,
  port: config.port,
  database: config.database,
  user: config.user,
  password: config.password,
  charset: 'UTF8MB4_GENERAL_CI',
  timezone: 'Z',
  dateStrings: true,
  supportBigNumbers: true,
  bigNumberStrings: true,
  multipleStatements: false,
  connectTimeout: 5000,
  enableKeepAlive: true,
  allowPublicKeyRetrieval: config.allowPublicKeyRetrieval,
});

export async function configureSession(connection: Connection): Promise<void> {
  await connection.query("SET SESSION time_zone = '+00:00'");
  await connection.query(
    "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY'",
  );
  await connection.query('SET SESSION innodb_lock_wait_timeout = 5');
  await connection.query('SET SESSION lock_wait_timeout = 10');
  await connection.query('SET SESSION max_execution_time = 5000');
}

export function createDatabasePool(config: DatabaseConfig): Pool {
  return mysql.createPool({
    ...options(config),
    connectionLimit: config.connectionLimit,
    waitForConnections: false,
    queueLimit: 0,
    maxIdle: config.connectionLimit,
    idleTimeout: 60000,
  });
}

export async function openDatabaseConnection(config: DatabaseConfig): Promise<Connection> {
  const connection = await mysql.createConnection(options(config));
  try {
    await configureSession(connection);
    return connection;
  } catch (error) {
    connection.destroy();
    throw error;
  }
}

export async function checkout(pool: Pool): Promise<PoolConnection> {
  const connection = await pool.getConnection();
  try {
    await configureSession(connection);
    return connection;
  } catch (error) {
    connection.destroy();
    throw error;
  }
}
