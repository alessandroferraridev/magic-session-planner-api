import pg from 'pg';
import type { Sql, TransactionRunner } from './command-store.js';

/** Transaction runner over a node-postgres pool (Workflow steps, tests). */
export function pgTransactionRunner(pool: pg.Pool): TransactionRunner {
  return async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client as unknown as Sql);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
}

export function createPgPool(database: {
  url: string;
  ssl: boolean;
  poolMax: number;
  connectTimeoutMs: number;
}): pg.Pool {
  return new pg.Pool({
    connectionString: database.url,
    ssl: database.ssl ? { rejectUnauthorized: true } : false,
    max: database.poolMax,
    connectionTimeoutMillis: database.connectTimeoutMs,
    idleTimeoutMillis: 10_000,
    application_name: 'magic-session-planner-workflow',
  });
}
