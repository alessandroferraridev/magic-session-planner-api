import { describe, expect, it } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import type { AppConfig } from '../config/app-config.js';
import { DisabledAppleClient } from './apple-client.js';
import type { AuthProofsService } from './auth-proofs.service.js';
import type { AuthProvidersService } from './auth-providers.service.js';
import type { AuthService } from './auth.service.js';
import { IdentityLinkService } from './identity-link.service.js';

describe('IdentityLinkService grant revocation', () => {
  it('defers revocation when the database is unavailable after unlinking', async () => {
    const proofs = {
      transaction: () => Promise.reject(new Error('database unavailable')),
    } as unknown as AuthProofsService;
    const service = new IdentityLinkService(
      { auth: { credentialKey: randomBytes(32) } } as unknown as AppConfig,
      {} as AuthProvidersService,
      proofs,
      {} as AuthService,
      new DisabledAppleClient(),
      () => new Date(),
    );
    // Best effort: the failure is logged and left to the maintenance run.
    await expect(
      (
        service as unknown as { revokeDueGrants(): Promise<void> }
      ).revokeDueGrants(),
    ).resolves.toBeUndefined();
  });
});
