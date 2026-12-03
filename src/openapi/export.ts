import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { apiVersion, createApp } from '../app.setup.js';
import { loadConfig } from '../config/app-config.js';
import { buildOpenApiDocument } from './openapi.js';

/**
 * Exports the OpenAPI document without serving HTTP or connecting to a
 * database, using the same builder as the /docs-json route. CI publishes the
 * result as a versioned artifact for every build, including production ones.
 */
async function main(outputPath: string): Promise<void> {
  const config = loadConfig({
    APP_ENV: 'test',
    DATABASE_URL: 'postgres://export:export@127.0.0.1:1/openapi_export',
    LOG_LEVEL: 'silent',
  });
  const app = await createApp(config);
  await app.init();
  const document = buildOpenApiDocument(app, apiVersion());
  await app.close();
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`);
  console.log(`OpenAPI ${document.info.version} written to ${outputPath}`);
}

main(process.argv[2] ?? 'openapi/openapi.json').catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
