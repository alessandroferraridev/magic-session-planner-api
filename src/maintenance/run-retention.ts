import {
  createPgPool,
  pgTransactionRunner,
} from '../commands/pg-transaction.js';
import { stepDatabaseConfig } from '../commands/step-database-config.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { runRetention } from './retention.js';

/**
 * Daily retention entry point: `node dist/maintenance/run-retention.js`.
 * Run by the scheduled "Maintenance" GitHub workflow with the environment's
 * direct database URL; prints only counts.
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  const pool = createPgPool({
    ...stepDatabaseConfig(process.env),
    connectTimeoutMs: 15_000,
  });
  try {
    const result = await pgTransactionRunner(pool)((tx) =>
      runRetention(tx, new Date()),
    );
    console.log(JSON.stringify({ retention: result }));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('Retention run failed:', (error as Error)?.message);
  process.exit(1);
});
