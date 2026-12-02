import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { stepDatabaseConfig } from '../commands/step-database-config.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { buildDataSourceOptions } from './typeorm-options.js';

/**
 * Controlled migration runner: `node dist/database/migrate.js run|revert|show`.
 * Validates only the database variables (no application secrets needed),
 * with the same SSL rules as the API. Migrations run inside a
 * single transaction so a failure leaves the schema unchanged.
 */
async function main(command: string | undefined): Promise<void> {
  loadLocalEnvFile();
  // Database variables only: migrations must not need application secrets.
  const database = stepDatabaseConfig(process.env);
  const dataSource = new DataSource(buildDataSourceOptions(database));
  await dataSource.initialize();
  try {
    switch (command) {
      case 'run': {
        const applied = await dataSource.runMigrations({ transaction: 'all' });
        console.log(
          applied.length
            ? `Applied: ${applied.map((m) => m.name).join(', ')}`
            : 'No pending migrations',
        );
        break;
      }
      case 'revert':
        await dataSource.undoLastMigration({ transaction: 'all' });
        console.log('Reverted the last migration');
        break;
      case 'show': {
        const pending = await dataSource.showMigrations();
        console.log(pending ? 'Pending migrations exist' : 'Schema is current');
        process.exitCode = pending ? 2 : 0;
        break;
      }
      default:
        console.error('Usage: migrate.js run|revert|show');
        process.exitCode = 64;
    }
  } finally {
    await dataSource.destroy();
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error('Migration command failed:', (error as Error)?.message);
  process.exit(1);
});
