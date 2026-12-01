/**
 * Jest runs in native ESM mode (NestJS 12 packages are ESM-only); scripts pass
 * --experimental-vm-modules. Three independent projects map to the documented
 * suites: unit (beside the source), integration and e2e (real PostGIS).
 */
const shared = {
  testEnvironment: 'node',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true, tsconfig: 'tsconfig.json' }],
  },
};

/** @type {import('jest').Config} */
export default {
  projects: [
    {
      ...shared,
      displayName: 'unit',
      testMatch: [
        '<rootDir>/src/**/*.spec.ts',
        '<rootDir>/test/support/**/*.spec.ts',
      ],
    },
    {
      ...shared,
      displayName: 'integration',
      testMatch: ['<rootDir>/test/integration/**/*.int-spec.ts'],
    },
    {
      ...shared,
      displayName: 'e2e',
      testMatch: ['<rootDir>/test/e2e/**/*.e2e-spec.ts'],
    },
  ],
  coverageProvider: 'v8',
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    // Process entry points: exercised by CI commands, not by Jest.
    '!src/main.ts',
    '!src/database/migrate.ts',
    '!src/openapi/export.ts',
    '!src/formats/catalogue/export.ts',
    // Workflow directives only run under the SWC plugin; verified on the
    // real runtime (local server and Vercel staging), not in Jest.
    '!src/workflows/**',
  ],
  coverageReporters: ['text-summary', 'lcov'],
  coverageThreshold: {
    global: { statements: 80, branches: 75, functions: 80, lines: 80 },
  },
};
