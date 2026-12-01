import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { ApiErrorDto } from '../common/errors/api-error.js';

export const BEARER_SCHEME = 'bearer';
export const DOCS_PATH = 'docs';

/**
 * Builds the OpenAPI document. Used both by the served /docs-json route and
 * by the CI export, so the two cannot drift apart.
 */
export function buildOpenApiDocument(
  app: INestApplication,
  version: string,
): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Magic Session Planner API')
    .setDescription(
      'REST API for organizing in-person Magic: The Gathering sessions. ' +
        'Business routes live under /v1; health routes are unversioned.',
    )
    .setVersion(version)
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Application access token issued after Google/Apple sign-in',
      },
      BEARER_SCHEME,
    )
    .build();

  return SwaggerModule.createDocument(app, config, {
    extraModels: [ApiErrorDto],
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });
}

/**
 * Registers Swagger UI at /docs and the OpenAPI JSON at /docs-json.
 * Callers must only invoke this when docs are enabled for the environment;
 * no YAML route is exposed.
 */
export function setupOpenApi(app: INestApplication, version: string): void {
  const document = buildOpenApiDocument(app, version);
  SwaggerModule.setup(DOCS_PATH, app, document, {
    jsonDocumentUrl: `${DOCS_PATH}-json`,
    raw: ['json'],
    swaggerOptions: { persistAuthorization: false },
  });
}
