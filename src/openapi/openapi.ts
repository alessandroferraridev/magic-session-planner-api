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

  const document = SwaggerModule.createDocument(app, config, {
    extraModels: [ApiErrorDto],
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });
  // Workflow queue/webhook routes are signed runtime internals, not API.
  for (const path of Object.keys(document.paths)) {
    if (path.includes('/.well-known/workflow/')) delete document.paths[path];
  }
  return document;
}

/**
 * Registers Swagger UI at /docs and the OpenAPI JSON at /docs-json.
 * Callers must only invoke this when docs are enabled for the environment;
 * no YAML route is exposed. With `cdn` assets (deployed functions, which do
 * not bundle swagger-ui-dist's static files) /docs is a minimal page loading
 * the pinned Swagger UI version from jsDelivr.
 */
export function setupOpenApi(
  app: INestApplication,
  version: string,
  assets: 'local' | 'cdn' = 'local',
): void {
  const document = buildOpenApiDocument(app, version);
  const cdn = assets === 'cdn';
  SwaggerModule.setup(DOCS_PATH, app, document, {
    jsonDocumentUrl: `${DOCS_PATH}-json`,
    raw: ['json'],
    ui: !cdn,
    swaggerOptions: { persistAuthorization: false },
  });
  if (cdn) {
    const html = swaggerUiCdnHtml();
    app
      .getHttpAdapter()
      .get(`/${DOCS_PATH}`, (_req: unknown, res: HtmlResponse) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(html);
      });
  }
}

interface HtmlResponse {
  setHeader(name: string, value: string): void;
  end(body: string): void;
}

/** Must equal the installed swagger-ui-dist version (checked by a unit test). */
export const SWAGGER_UI_VERSION = '5.35.0';
export const SWAGGER_UI_CDN = `https://cdn.jsdelivr.net/npm/swagger-ui-dist@${SWAGGER_UI_VERSION}`;

export function swaggerUiCdnHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Magic Session Planner API</title>
<link rel="stylesheet" href="${SWAGGER_UI_CDN}/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="${SWAGGER_UI_CDN}/swagger-ui-bundle.js" crossorigin="anonymous"></script>
<script>
window.ui = SwaggerUIBundle({ url: './${DOCS_PATH}-json', dom_id: '#swagger-ui', persistAuthorization: false });
</script>
</body>
</html>
`;
}
