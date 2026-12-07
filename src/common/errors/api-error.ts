import { HttpException, HttpStatus } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Stable machine-readable error codes. The app localizes messages from these
 * codes; never rename an existing code.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  CONTENT_NOT_ALLOWED: 'CONTENT_NOT_ALLOWED',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INVALID_IDEMPOTENCY_KEY: 'INVALID_IDEMPOTENCY_KEY',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  IDEMPOTENCY_KEY_EXPIRED: 'IDEMPOTENCY_KEY_EXPIRED',
  OPERATION_EXPIRED: 'OPERATION_EXPIRED',
  OPERATION_NOT_FOUND: 'OPERATION_NOT_FOUND',
  PROBE_REJECTED: 'PROBE_REJECTED',
  AUTH_PROVIDER_DISABLED: 'AUTH_PROVIDER_DISABLED',
  AUTH_TRANSACTION_INVALID: 'AUTH_TRANSACTION_INVALID',
  PROVIDER_CREDENTIAL_INVALID: 'PROVIDER_CREDENTIAL_INVALID',
  REFRESH_TOKEN_INVALID: 'REFRESH_TOKEN_INVALID',
  ACCOUNT_UNAVAILABLE: 'ACCOUNT_UNAVAILABLE',
  INSTALLATION_MISMATCH: 'INSTALLATION_MISMATCH',
  ONBOARDING_REQUIRED: 'ONBOARDING_REQUIRED',
  POLICY_VERSION_OUTDATED: 'POLICY_VERSION_OUTDATED',
  IDENTITY_ALREADY_LINKED: 'IDENTITY_ALREADY_LINKED',
  PROVIDER_ALREADY_LINKED: 'PROVIDER_ALREADY_LINKED',
  IDENTITY_NOT_LINKED: 'IDENTITY_NOT_LINKED',
  LAST_IDENTITY: 'LAST_IDENTITY',
  GEOCODING_UNAVAILABLE: 'GEOCODING_UNAVAILABLE',
  CITY_UNRESOLVED: 'CITY_UNRESOLVED',
  VENUE_LIMIT_REACHED: 'VENUE_LIMIT_REACHED',
  SUGGESTION_LIMIT_REACHED: 'SUGGESTION_LIMIT_REACHED',
  FORMAT_PROFILE_CHANGED: 'FORMAT_PROFILE_CHANGED',
  UNSUPPORTED_FORMAT_SCHEMA: 'UNSUPPORTED_FORMAT_SCHEMA',
  TABLE_FULL: 'TABLE_FULL',
  PARTICIPATION_UNAVAILABLE: 'PARTICIPATION_UNAVAILABLE',
  BLOCK_LIMIT_REACHED: 'BLOCK_LIMIT_REACHED',
  DRAFT_LIMIT_REACHED: 'DRAFT_LIMIT_REACHED',
  PUBLISHED_LIMIT_REACHED: 'PUBLISHED_LIMIT_REACHED',
  MEMBERSHIP_LIMIT_REACHED: 'MEMBERSHIP_LIMIT_REACHED',
  SESSION_CLOSED: 'SESSION_CLOSED',
  JOINING_CLOSED: 'JOINING_CLOSED',
  REQUEST_LIMIT_REACHED: 'REQUEST_LIMIT_REACHED',
  REQUEST_REJECTED: 'REQUEST_REJECTED',
  SLOT_UNAVAILABLE: 'SLOT_UNAVAILABLE',
  OPERATION_SUPERSEDED: 'OPERATION_SUPERSEDED',
  COMMAND_LIMIT_REACHED: 'COMMAND_LIMIT_REACHED',
  SCOREBOARD_CLOSED: 'SCOREBOARD_CLOSED',
  GAME_LIMIT_REACHED: 'GAME_LIMIT_REACHED',
  GUEST_LIMIT_REACHED: 'GUEST_LIMIT_REACHED',
  GUEST_IN_USE: 'GUEST_IN_USE',
  MEMBER_NOT_ELIGIBLE: 'MEMBER_NOT_ELIGIBLE',
  DUPLICATE_MEMBER: 'DUPLICATE_MEMBER',
  GAME_FINISHED: 'GAME_FINISHED',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class FieldErrorDto {
  @ApiProperty({ example: 'radiusKm' })
  field: string;

  @ApiProperty({ example: ['max'], description: 'Failed constraint names' })
  constraints: string[];
}

export class ApiErrorDto {
  @ApiProperty({ enum: Object.values(ErrorCode), example: 'VALIDATION_FAILED' })
  code: ErrorCode;

  @ApiProperty({ example: 'Request validation failed' })
  message: string;

  @ApiPropertyOptional({ type: [FieldErrorDto] })
  fieldErrors?: FieldErrorDto[];

  @ApiProperty({ example: '0b5d8a52-4c1f-4c53-9c4d-6f2f1a0b7c11' })
  requestId: string;
}

export interface FieldError {
  field: string;
  constraints: string[];
}

/** Application exception carrying a stable error code. */
export class ApiException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    status: HttpStatus,
    message: string,
    readonly fieldErrors?: FieldError[],
  ) {
    super({ code, message, fieldErrors }, status);
  }
}

const STATUS_TO_CODE: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.VALIDATION_FAILED,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.METHOD_NOT_ALLOWED]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.UNPROCESSABLE_ENTITY]: ErrorCode.CONTENT_NOT_ALLOWED,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.SERVICE_UNAVAILABLE,
};

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'Request validation failed',
  UNAUTHENTICATED: 'Authentication is required',
  FORBIDDEN: 'This operation is not allowed',
  NOT_FOUND: 'Resource not found',
  CONFLICT: 'The request conflicts with the current state',
  PAYLOAD_TOO_LARGE: 'Request body is too large',
  CONTENT_NOT_ALLOWED: 'Content is not allowed',
  RATE_LIMITED: 'Too many requests',
  INTERNAL_ERROR: 'An unexpected error occurred',
  SERVICE_UNAVAILABLE: 'Service temporarily unavailable',
  INVALID_IDEMPOTENCY_KEY: 'Idempotency-Key must be a current UUIDv7',
  IDEMPOTENCY_CONFLICT: 'This idempotency key was used for a different request',
  IDEMPOTENCY_KEY_EXPIRED:
    'This idempotency key is too old; start a new request',
  OPERATION_EXPIRED: 'The operation expired before it could run',
  OPERATION_NOT_FOUND: 'Operation not found',
  PROBE_REJECTED: 'The probe command was rejected',
  AUTH_PROVIDER_DISABLED: 'This sign-in method is not available',
  AUTH_TRANSACTION_INVALID:
    'The sign-in attempt expired or was already used; start again',
  PROVIDER_CREDENTIAL_INVALID: 'The sign-in credential could not be verified',
  REFRESH_TOKEN_INVALID: 'The session is no longer valid; sign in again',
  ACCOUNT_UNAVAILABLE: 'This account is not available',
  INSTALLATION_MISMATCH:
    'Push can be registered only for the installation you are signed in on',
  ONBOARDING_REQUIRED: 'Complete your profile to continue',
  POLICY_VERSION_OUTDATED: 'Please review the current terms before continuing',
  IDENTITY_ALREADY_LINKED: 'This sign-in account belongs to another profile',
  PROVIDER_ALREADY_LINKED: 'This sign-in method is already linked',
  IDENTITY_NOT_LINKED: 'This sign-in method is not linked',
  LAST_IDENTITY: 'The last sign-in method cannot be removed',
  GEOCODING_UNAVAILABLE: 'Address lookup is temporarily unavailable',
  CITY_UNRESOLVED: 'No city could be found for this location',
  VENUE_LIMIT_REACHED: 'You have reached the maximum number of saved venues',
  SUGGESTION_LIMIT_REACHED:
    'You already have the maximum number of open suggestions',
  FORMAT_PROFILE_CHANGED: 'The format revision changed; pick the format again',
  UNSUPPORTED_FORMAT_SCHEMA:
    'This format setup is not supported; update the app',
  TABLE_FULL: 'There are no seats left',
  PARTICIPATION_UNAVAILABLE: 'You cannot take part in this game',
  BLOCK_LIMIT_REACHED:
    'You have reached the maximum number of blocked users; remove an old block first',
  DRAFT_LIMIT_REACHED: 'You have reached the maximum number of drafts',
  PUBLISHED_LIMIT_REACHED:
    'You have reached the maximum number of published games',
  MEMBERSHIP_LIMIT_REACHED:
    'You have reached the maximum number of active games',
  SESSION_CLOSED: 'This session can no longer be changed',
  JOINING_CLOSED: 'This game has already started; joining is closed',
  REQUEST_LIMIT_REACHED: 'This game has too many pending requests',
  REQUEST_REJECTED: 'The host declined your request for this game',
  SLOT_UNAVAILABLE: 'That group, team or role has no room',
  OPERATION_SUPERSEDED:
    'A later withdrawal replaced this request before it ran',
  COMMAND_LIMIT_REACHED:
    'You have too many actions in progress; wait for one to finish',
  SCOREBOARD_CLOSED: 'The games of this session can no longer be changed',
  GAME_LIMIT_REACHED: 'This session has the maximum number of games',
  GUEST_LIMIT_REACHED: 'This session has the maximum number of guests',
  GUEST_IN_USE: 'This guest played a game; rename it instead',
  MEMBER_NOT_ELIGIBLE:
    'Only the host, approved players and guests of the session can play',
  DUPLICATE_MEMBER: 'A person can be on only one side of a game',
  GAME_FINISHED: 'This game is over; reopen it to change the counters',
};

export function codeForStatus(status: number): ErrorCode {
  return (
    STATUS_TO_CODE[status] ??
    (status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.VALIDATION_FAILED)
  );
}

export function defaultMessage(code: ErrorCode): string {
  return DEFAULT_MESSAGES[code];
}
