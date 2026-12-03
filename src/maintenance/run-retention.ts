import {
  createPgPool,
  pgTransactionRunner,
} from '../commands/pg-transaction.js';
import { createAppleClient } from '../auth/apple-client.js';
import { parseAppleConfig, parseCredentialKey } from '../auth/apple-config.js';
import { processProviderRevocations } from '../auth/provider-revocations.js';
import { stepDatabaseConfig } from '../commands/step-database-config.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { runRetention } from './retention.js';

/**
 * Daily retention entry point: `node dist/maintenance/run-retention.js`.
 * Run by the scheduled "Maintenance" GitHub workflow with the environment's
 * direct database URL; prints only counts. With the APPLE_* variables and
 * AUTH_CREDENTIAL_KEY present it also retries queued Apple grant revocations.
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  const pool = createPgPool({
    ...stepDatabaseConfig(process.env),
    connectTimeoutMs: 15_000,
  });
  try {
    const transaction = pgTransactionRunner(pool);
    const result = await transaction((tx) => runRetention(tx, new Date()));
    console.log(JSON.stringify({ retention: result }));

    // Retry queued Apple grant revocations when Apple is configured here.
    const apple = parseAppleConfig(process.env).config;
    const key = parseCredentialKey(process.env.AUTH_CREDENTIAL_KEY);
    if (apple && key instanceof Buffer) {
      const revocations = await transaction((tx) =>
        processProviderRevocations(
          tx,
          { apple: createAppleClient(apple), credentialKey: key },
          new Date(),
          100,
        ),
      );
      console.log(JSON.stringify({ providerRevocations: revocations }));
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('Retention run failed:', (error as Error)?.message);
  process.exit(1);
});
