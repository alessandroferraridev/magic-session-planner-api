import { describe, expect, it } from '@jest/globals';
import { deployedRevision } from './health.controller.js';

describe('deployedRevision', () => {
  it('uses a 12-character commit SHA on Vercel and "local" elsewhere', () => {
    expect(
      deployedRevision({ VERCEL_GIT_COMMIT_SHA: '8036caa1234567890abcdef' }),
    ).toBe('8036caa12345');
    expect(deployedRevision({})).toBe('local');
    expect(deployedRevision({ VERCEL_GIT_COMMIT_SHA: '' })).toBe('local');
  });
});
