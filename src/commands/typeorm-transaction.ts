import type { DataSource } from 'typeorm';
import type { Sql, TransactionRunner } from './command-store.js';

/** Transaction runner over the application's TypeORM connection pool. */
export function typeormTransactionRunner(
  dataSource: DataSource,
): TransactionRunner {
  return async (fn) => {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    const sql: Sql = {
      query: async <T>(text: string, params?: unknown[]) => {
        const result = await runner.query(text, params, true);
        return { rows: (result.records ?? []) as T[] };
      },
    };
    try {
      const value = await fn(sql);
      await runner.commitTransaction();
      return value;
    } catch (error) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  };
}
