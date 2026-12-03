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
    '!src/maintenance/run-retention.ts',
    // Workflow directives only run under the SWC plugin; verified on the
    // real runtime (local server and Vercel staging), not in Jest.
    '!src/workflows/**',
  ],
  coverageReporters: ['text-summary', 'lcov'],
  coverageThreshold: {
    global: { statements: 80, branches: 75, functions: 80, lines: 80 },
    // Critical authentication logic: 90% branches (testing-strategy.md).
    // Controllers, DTOs and the guard's constructor only add decorator-metadata
    // artifact branches; their behavior is covered by the HTTP E2E suite.
    './src/auth/{auth.service,auth-store,auth-keys.service,provider-token-verifier,throttle,profile-rules,me.service,auth-crypto,auth-providers.service,identity-providers,auth-proofs.service,identity-link.service,provider-revocations,credential-cipher,apple-config}.ts':
      { branches: 90, statements: 90 },
    // Seat capacity, membership transitions, slots, sync revisions and durable
    // business commands (step 5).
    './src/{sessions/participation-core,sessions/participation-store,sessions/slot-rules,sessions/session-rules,notifications/notifications-store,commands/user-command-execution,push/push-delivery,push/push-store,push/push-messages,sessions/session-completion,sessions/blocks-core,account/account-deletion}.ts':
      { branches: 90, statements: 90 },
    // Exact-location privacy and geocoding admission (roadmap step 3).
    './src/{places/geocoder,places/places.service,places/places-store,common/validation/text-rules,common/validation/public-text-filter,formats/selection/format-selection,formats/formats.service,sessions/sessions.service,sessions/sessions-store,discovery/discovery.service,discovery/discovery-store}.ts':
      { branches: 90, statements: 90 },
  },
};
