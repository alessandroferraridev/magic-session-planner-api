import 'reflect-metadata';
import { createApp } from './app.setup.js';
import { ConfigValidationError, loadConfig } from './config/app-config.js';
import { loadLocalEnvFile } from './config/load-env-file.js';

async function bootstrap(): Promise<void> {
  loadLocalEnvFile();
  const config = loadConfig(process.env);
  const app = await createApp(config);
  await app.listen(config.port, '0.0.0.0');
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
