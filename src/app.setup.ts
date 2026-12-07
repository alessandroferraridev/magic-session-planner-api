import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import type { ModuleMetadata } from '@nestjs/common';
import type { Request, Response } from 'express';
import { defaultMessage, ErrorCode } from './common/errors/api-error.js';
import { AppModule, type AppModuleOptions } from './app.module.js';
import { requestIdMiddleware } from './common/logging/logger-options.js';
import { createValidationPipe } from './common/validation/validation.js';
import type { AppConfig } from './config/app-config.js';
import { setupOpenApi } from './openapi/openapi.js';

export const API_PREFIX = 'v1';
/** Maximum public business DTO body (see admission limits). */
export const JSON_BODY_LIMIT = '16kb';

/**
 * API version for the OpenAPI document. Bundled serverless functions do not
 * ship package.json, so fall back to an explicit APP_VERSION or the deployed
 * commit.
 */
export function apiVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    // Not available in a bundled function.
  }
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7);
  return process.env.APP_VERSION ?? (sha ? `0.0.0+${sha}` : '0.0.0');
}

/** Applies cross-cutting HTTP configuration shared by main and tests. */
export function configureApp(
  app: NestExpressApplication,
  config: AppConfig,
): NestExpressApplication {
  app.useLogger(app.get(Logger));
  app.use(requestIdMiddleware);
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  // Apple's browser callback form-posts its result (same size bound).
  app.useBodyParser('urlencoded', { limit: JSON_BODY_LIMIT, extended: false });
  app.disable('x-powered-by');
  // Web app (web.md): exact allowed origins, bearer tokens, never cookies.
  // Other origins receive no CORS headers, so browsers block them.
  if (config.web.allowedOrigins.length > 0) {
    app.enableCors({
      origin: [...config.web.allowedOrigins],
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
      exposedHeaders: ['ETag', 'Retry-After', 'X-Request-Id'],
      credentials: false,
      maxAge: 600,
    });
  }
  // Vercel terminates TLS and appends the client address to X-Forwarded-For.
  if (process.env.VERCEL) app.set('trust proxy', 1);
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health/live', 'health/ready'] });
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();
  if (config.apiDocsEnabled) {
    // VERCEL is set by the platform in every deployed function.
    setupOpenApi(app, apiVersion(), process.env.VERCEL ? 'cdn' : 'local');
  }
  return app;
}

/**
 * Paths outside the /v1 prefix (and disabled docs routes) would otherwise get
 * Express' HTML 404. Registered after init so it runs after every route.
 */
function registerNotFoundFallback(app: NestExpressApplication): void {
  app.use((req: Request & { id?: unknown }, res: Response) => {
    res.status(404).json({
      code: ErrorCode.NOT_FOUND,
      message: defaultMessage(ErrorCode.NOT_FOUND),
      requestId: typeof req.id === 'string' ? req.id : 'unknown',
    });
  });
}

/**
 * Creates and initializes a fully configured application.
 * `imports` lets tests add modules.
 */
export async function createApp(
  config: AppConfig,
  extra: Pick<ModuleMetadata, 'imports'> & AppModuleOptions = {},
  factory: Pick<typeof NestFactory, 'create'> = NestFactory,
): Promise<NestExpressApplication> {
  const root = AppModule.register(config, extra);
  root.imports = [...(root.imports ?? []), ...(extra.imports ?? [])];
  const app = await factory.create<NestExpressApplication>(root, {
    bufferLogs: true,
    bodyParser: false,
  });
  configureApp(app, config);
  await app.init();
  registerNotFoundFallback(app);
  return app;
}
