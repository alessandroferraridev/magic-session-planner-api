import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp } from './app.setup.js';
import { ConfigValidationError, loadConfig } from './config/app-config.js';
import { loadLocalEnvFile } from './config/load-env-file.js';

/**
 * Process entrypoint. Locally it listens on PORT; on Vercel the NestJS
 * framework preset detects this file (it must import @nestjs/core) and serves
 * the listening application as a function.
 */
async function bootstrap(): Promise<NestExpressApplication> {
  loadLocalEnvFile();
  const config = loadConfig(process.env);
  const app = await createApp(config, {}, NestFactory);
  await app.listen(config.port, '0.0.0.0');
  return app;
}

bootstrap().catch((error: unknown) => {
  // Config errors list variable names only, never values.
  const message =
    error instanceof ConfigValidationError
      ? error.message
      : 'API failed to start';
  console.error(message);
  if (!(error instanceof ConfigValidationError)) console.error(error);
  process.exit(1);
});
