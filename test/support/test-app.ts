import type { ModuleMetadata } from '@nestjs/common';
import type { AppModuleOptions } from '../../src/app.module.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { createApp } from '../../src/app.setup.js';
import type { AppConfig } from '../../src/config/app-config.js';
import { buildDataSourceOptions } from '../../src/database/typeorm-options.js';

/** Boots the complete HTTP application exactly as main.ts configures it. */
export async function startTestApp(
  config: AppConfig,
  extra: Pick<ModuleMetadata, 'imports'> & AppModuleOptions = {},
): Promise<NestExpressApplication> {
  return createApp(config, extra);
}

/** Applies production migrations to a test database. */
export async function migrate(
  databaseUrl: string,
  config: AppConfig,
): Promise<void> {
  const ds = new DataSource(
    buildDataSourceOptions({ ...config.database, url: databaseUrl }),
  );
  await ds.initialize();
  try {
    await ds.runMigrations({ transaction: 'all' });
  } finally {
    await ds.destroy();
  }
}
