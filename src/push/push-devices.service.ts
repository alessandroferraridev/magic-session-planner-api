import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { keyedHash } from '../auth/auth-crypto.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { AuthProofsService, rateLimited } from '../auth/auth-proofs.service.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import type { Sql } from '../commands/command-store.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import { DatabaseConnection } from '../database/database-connection.js';
import type {
  PushDeviceDto,
  RegisterPushDeviceDto,
} from './push-devices.dto.js';
import * as store from './push-store.js';

/** Foreground registration renews the association; generous but bounded. */
export const PUSH_THROTTLES = {
  user: { limit: 20, windowMs: 60_000 },
  ip: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, ThrottleRule>;

/**
 * Push registration: a synchronous idempotent control update
 * (delivery-and-recovery.md). Only the installation of the current auth
 * session can register, so one installation belongs to one signed-in user;
 * signing in with another account rebinds it atomically.
 */
@Injectable()
export class PushDevicesService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    private readonly proofs: AuthProofsService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  private async throttle(tx: Sql, userId: string, ip: string, now: Date) {
    const ipKey = keyedHash(this.keys.hashKey, `ip:${ip}`);
    for (const [bucket, rule] of [
      [`push:user:${userId}`, PUSH_THROTTLES.user],
      [`push:ip:${ipKey}`, PUSH_THROTTLES.ip],
    ] as const) {
      const result = await hit(tx, bucket, rule, now);
      if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
    }
  }

  /** Locks the actor, admits, and checks the installation (lock order). */
  private async begin(
    tx: Sql,
    userId: string,
    authSessionId: string,
    ip: string,
    installationId: string,
    now: Date,
  ): Promise<string> {
    await tx.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    await this.throttle(tx, userId, ip, now);
    const hash = this.proofs.installationHash(installationId);
    if ((await store.sessionInstallation(tx, authSessionId)) !== hash)
      throw new ApiException(
        ErrorCode.INSTALLATION_MISMATCH,
        HttpStatus.FORBIDDEN,
        'Push can be registered only for the installation you are signed in on',
      );
    return hash;
  }

  async register(
    userId: string,
    authSessionId: string,
    ip: string,
    installationId: string,
    input: RegisterPushDeviceDto,
  ): Promise<PushDeviceDto> {
    const transaction = await this.transaction();
    const row = await transaction(async (tx) => {
      const now = this.clock();
      const hash = await this.begin(
        tx,
        userId,
        authSessionId,
        ip,
        installationId,
        now,
      );
      return store.upsertDevice(
        tx,
        {
          userId,
          authSessionId,
          installationHash: hash,
          token: input.token,
          platform: input.platform,
          enabled: input.enabled,
        },
        now,
      );
    });
    return {
      installationId,
      platform: row.platform,
      enabled: row.enabled,
      tokenValid: row.disabled_reason === null,
      lastSeenAt: row.last_seen_at.toISOString(),
    };
  }

  async remove(
    userId: string,
    authSessionId: string,
    ip: string,
    installationId: string,
  ): Promise<void> {
    const transaction = await this.transaction();
    await transaction(async (tx) => {
      const hash = await this.begin(
        tx,
        userId,
        authSessionId,
        ip,
        installationId,
        this.clock(),
      );
      await store.removeDevice(tx, userId, hash);
    });
  }
}
