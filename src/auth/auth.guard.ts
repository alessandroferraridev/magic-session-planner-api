import {
  applyDecorators,
  createParamDecorator,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ApiErrorDto,
  ApiException,
  ErrorCode,
} from '../common/errors/api-error.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { BEARER_SCHEME } from '../openapi/openapi.js';
import { SESSION_INACTIVITY_MS } from './auth-crypto.js';
import { AuthKeysService } from './auth-keys.service.js';
import { findActiveSession } from './auth-store.js';
import { AUTH_CLOCK } from './auth.service.js';

export interface AuthContext {
  userId: string;
  sessionId: string;
  onboarded: boolean;
}

type AuthedRequest = Request & { auth?: AuthContext };

const ALLOW_INCOMPLETE = 'auth:allowIncompleteOnboarding';

/**
 * Validates the application JWT and then the current session/account state in
 * PostgreSQL on every request, so logout, revocation and suspension apply
 * immediately (authentication.md). Product routes also require completed
 * onboarding unless marked with AllowIncompleteOnboarding().
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly keys: AuthKeysService,
    private readonly database: DatabaseConnection,
    private readonly reflector: Reflector,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const header = request.headers.authorization;
    const token =
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice(7).trim()
        : '';
    const claims = token ? await this.keys.verifyAccessToken(token) : null;
    if (!claims) throw unauthenticated();

    const transaction = typeormTransactionRunner(
      await this.database.ensureInitialized(),
    );
    const state = await transaction((tx) =>
      findActiveSession(
        tx,
        claims.sessionId,
        claims.userId,
        this.clock(),
        SESSION_INACTIVITY_MS,
      ),
    );
    if (!state) throw unauthenticated();

    const allowIncomplete = this.reflector.getAllAndOverride<boolean>(
      ALLOW_INCOMPLETE,
      [context.getHandler(), context.getClass()],
    );
    if (!state.onboarded && !allowIncomplete) {
      throw new ApiException(
        ErrorCode.ONBOARDING_REQUIRED,
        HttpStatus.FORBIDDEN,
        'Complete your profile to continue',
      );
    }
    request.auth = {
      userId: claims.userId,
      sessionId: claims.sessionId,
      onboarded: state.onboarded,
    };
    return true;
  }
}

function unauthenticated(): ApiException {
  return new ApiException(
    ErrorCode.UNAUTHENTICATED,
    HttpStatus.UNAUTHORIZED,
    'Authentication is required',
  );
}

/** Protects a route with the application access token (documented in OpenAPI). */
export function Authenticated(): MethodDecorator & ClassDecorator {
  return applyDecorators(
    UseGuards(AccessTokenGuard),
    ApiBearerAuth(BEARER_SCHEME),
    ApiUnauthorizedResponse({
      type: ApiErrorDto,
      description: 'UNAUTHENTICATED',
    }),
    ApiForbiddenResponse({
      type: ApiErrorDto,
      description: 'ONBOARDING_REQUIRED or other forbidden state',
    }),
  );
}

/** Allows accounts that have not finished onboarding (profile, identity, sessions). */
export const AllowIncompleteOnboarding = () =>
  SetMetadata(ALLOW_INCOMPLETE, true);

export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => {
    const auth = context.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth) throw unauthenticated();
    return auth;
  },
);
