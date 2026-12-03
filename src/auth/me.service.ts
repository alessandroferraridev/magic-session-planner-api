import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { removeSessionDevices } from '../push/push-store.js';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { DatabaseConnection } from '../database/database-connection.js';
import * as store from './auth-store.js';
import type {
  AuthSessionListDto,
  IdentityListDto,
  MeDto,
  UpdateMeRequestDto,
} from './auth.dto.js';
import { AUTH_CLOCK } from './auth-clock.js';
import { checkDisplayName, CURRENT_POLICY_VERSION } from './profile-rules.js';

/** Own profile, onboarding, devices and linked identities. */
@Injectable()
export class MeService {
  constructor(
    private readonly database: DatabaseConnection,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  async get(userId: string): Promise<MeDto> {
    const transaction = await this.transaction();
    const user = await transaction((tx) => store.findUser(tx, userId));
    if (!user)
      throw new ApiException(
        ErrorCode.NOT_FOUND,
        HttpStatus.NOT_FOUND,
        'Resource not found',
      );
    return toMe(user);
  }

  /**
   * Profile/locale updates and the versioned onboarding steps. The 18+
   * declaration cannot be withdrawn; completing every step sets onboarded_at
   * atomically.
   */
  async update(userId: string, input: UpdateMeRequestDto): Promise<MeDto> {
    let displayName: string | undefined;
    if (input.displayName !== undefined) {
      const check = checkDisplayName(input.displayName);
      if (!check.ok) {
        if (check.reason === 'blocked') {
          throw new ApiException(
            ErrorCode.CONTENT_NOT_ALLOWED,
            HttpStatus.UNPROCESSABLE_ENTITY,
            'Content is not allowed',
            [{ field: 'displayName', constraints: ['contentNotAllowed'] }],
          );
        }
        throw new ApiException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          'Request validation failed',
          [
            {
              field: 'displayName',
              constraints: [
                check.reason === 'length' ? 'length' : 'characters',
              ],
            },
          ],
        );
      }
      displayName = check.value;
    }
    if (
      input.acceptPolicyVersion !== undefined &&
      input.acceptPolicyVersion !== CURRENT_POLICY_VERSION
    ) {
      throw new ApiException(
        ErrorCode.POLICY_VERSION_OUTDATED,
        HttpStatus.CONFLICT,
        'Please review the current terms before continuing',
      );
    }

    const transaction = await this.transaction();
    const updated = await transaction(async (tx) => {
      const now = this.clock();
      const user = await store.lockUser(tx, userId);
      if (!user)
        throw new ApiException(
          ErrorCode.NOT_FOUND,
          HttpStatus.NOT_FOUND,
          'Resource not found',
        );
      const next = {
        display_name: displayName ?? user.display_name,
        preferred_locale: input.preferredLocale ?? user.preferred_locale,
        adult_declared_at:
          user.adult_declared_at ?? (input.adultDeclaration ? now : null),
        policy_version: input.acceptPolicyVersion ?? user.policy_version,
        policy_accepted_at: input.acceptPolicyVersion
          ? now
          : user.policy_accepted_at,
      };
      const complete =
        next.display_name !== null &&
        next.adult_declared_at !== null &&
        next.policy_version === CURRENT_POLICY_VERSION;
      const { rows } = await tx.query<store.UserRow>(
        `UPDATE users SET display_name = $2, preferred_locale = $3, adult_declared_at = $4,
                policy_version = $5, policy_accepted_at = $6,
                onboarded_at = COALESCE(onboarded_at, $7), updated_at = $8
          WHERE id = $1 RETURNING *`,
        [
          userId,
          next.display_name,
          next.preferred_locale,
          next.adult_declared_at,
          next.policy_version,
          next.policy_accepted_at,
          complete ? now : null,
          now,
        ],
      );
      return rows[0] as store.UserRow;
    });
    return toMe(updated);
  }

  async sessions(
    userId: string,
    currentSessionId: string,
  ): Promise<AuthSessionListDto> {
    const transaction = await this.transaction();
    const rows = await transaction((tx) =>
      store.listSessions(tx, userId, this.clock()),
    );
    return {
      sessions: rows.map((s) => ({
        id: s.id,
        platform: s.platform,
        createdAt: new Date(s.created_at).toISOString(),
        lastUsedAt: new Date(s.last_used_at).toISOString(),
        current: s.id === currentSessionId,
      })),
    };
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const transaction = await this.transaction();
    const revoked = await transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `UPDATE auth_sessions SET revoked_at = $3, revoked_reason = 'revoked-by-user'
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
        [sessionId, userId, this.clock()],
      );
      await removeSessionDevices(
        tx,
        rows.map((r) => r.id),
      );
      return rows.length > 0;
    });
    if (!revoked)
      throw new ApiException(
        ErrorCode.NOT_FOUND,
        HttpStatus.NOT_FOUND,
        'Resource not found',
      );
  }

  async identities(userId: string): Promise<IdentityListDto> {
    const transaction = await this.transaction();
    const rows = await transaction((tx) => store.listIdentities(tx, userId));
    return {
      identities: rows.map((r) => ({
        provider: r.provider,
        linkedAt: new Date(r.created_at).toISOString(),
      })),
    };
  }
}

function toMe(user: store.UserRow): MeDto {
  return {
    id: user.id,
    displayName: user.display_name,
    preferredLocale: user.preferred_locale,
    adultDeclared: user.adult_declared_at !== null,
    policyVersion: user.policy_version,
    currentPolicyVersion: CURRENT_POLICY_VERSION,
    onboardingComplete: user.onboarded_at !== null,
  };
}
