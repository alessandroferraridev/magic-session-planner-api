import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { FORMAT_CATALOGUE } from './catalogue.js';
import { validateCatalogue } from './catalogue-rules.js';
import { buildClientMetadata } from './client-metadata.js';

/**
 * Writes the app-safe catalogue snapshot after validating the catalogue.
 * Usage: node dist/formats/catalogue/export.js catalogue/format-catalogue.json
 */
const output = process.argv[2] ?? 'catalogue/format-catalogue.json';
const problems = validateCatalogue(FORMAT_CATALOGUE);
if (problems.length > 0) {
  console.error(`Format catalogue is invalid:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(
  output,
  `${JSON.stringify(buildClientMetadata(FORMAT_CATALOGUE), null, 2)}\n`,
);
console.log(
  `Format catalogue ${FORMAT_CATALOGUE.revision}: ${FORMAT_CATALOGUE.definitions.length} formats written to ${output}`,
);
