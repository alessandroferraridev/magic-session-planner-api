import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
  SWAGGER_UI_CDN,
  SWAGGER_UI_VERSION,
  swaggerUiCdnHtml,
} from './openapi.js';

describe('Swagger UI CDN page', () => {
  it('pins the CDN to the installed swagger-ui-dist version', () => {
    const installed = JSON.parse(
      readFileSync('node_modules/swagger-ui-dist/package.json', 'utf8'),
    ) as { version: string };
    expect(SWAGGER_UI_VERSION).toBe(installed.version);
  });

  it('loads only pinned assets and the local OpenAPI document', () => {
    const html = swaggerUiCdnHtml();
    const urls = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    expect(urls).toEqual([
      `${SWAGGER_UI_CDN}/swagger-ui.css`,
      `${SWAGGER_UI_CDN}/swagger-ui-bundle.js`,
    ]);
    expect(html).toContain("url: './docs-json'");
    expect(html).toContain('persistAuthorization: false');
  });
});
