import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

const B64URL_43 = /^[A-Za-z0-9_-]{43}$/;

export class AuthStartRequestDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    description: 'Random per-install ID kept in secure storage',
  })
  @IsUUID()
  installationId: string;

  @ApiProperty({ type: String, enum: ['android', 'ios'] })
  @IsIn(['android', 'ios'])
  platform: 'android' | 'ios';

  @ApiProperty({
    type: String,
    description:
      'base64url(SHA-256(codeVerifier)), 43 characters; the verifier stays on the device',
  })
  @Matches(B64URL_43)
  codeChallenge: string;
}

export class AuthStartResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  transactionId: string;

  @ApiProperty({
    type: String,
    description:
      'Pass to the provider SDK; it must come back inside the ID token',
  })
  nonce: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: string;
}

export class AuthExchangeRequestDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  transactionId: string;

  @ApiProperty({
    type: String,
    description: 'Verifier whose S256 challenge was sent to start',
  })
  @IsString()
  @Length(43, 128)
  @Matches(/^[A-Za-z0-9._~-]+$/)
  codeVerifier: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  installationId: string;

  @ApiProperty({
    type: String,
    description: 'OpenID Connect ID token returned by the provider SDK',
  })
  @IsString()
  @MaxLength(8192)
  idToken: string;
}

export class AuthUserSummaryDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty({
    type: Boolean,
    description:
      'False until the 18+ declaration, policy acknowledgement and display name are complete',
  })
  onboardingComplete: boolean;
}

export class AuthTokensDto {
  @ApiProperty({
    type: String,
    description: 'RS256 JWT, 15 minutes; keep in memory only',
  })
  accessToken: string;

  @ApiProperty({ type: String, format: 'date-time' })
  accessTokenExpiresAt: string;

  @ApiProperty({
    type: String,
    description: 'Opaque single-use secret; store in secure storage',
  })
  refreshToken: string;

  @ApiProperty({ type: String, format: 'date-time' })
  refreshTokenExpiresAt: string;

  @ApiProperty({ type: AuthUserSummaryDto })
  user: AuthUserSummaryDto;
}

export class RefreshRequestDto {
  @ApiProperty({ type: String })
  @IsString()
  @Matches(B64URL_43)
  refreshToken: string;
}

export class MeDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  displayName: string | null;

  @ApiProperty({ type: String, enum: ['en', 'it'] })
  preferredLocale: 'en' | 'it';

  @ApiProperty({ type: Boolean })
  adultDeclared: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Policy version the user acknowledged',
  })
  policyVersion: string | null;

  @ApiProperty({
    type: String,
    description: 'Policy version that must be acknowledged',
  })
  currentPolicyVersion: string;

  @ApiProperty({ type: Boolean })
  onboardingComplete: boolean;
}

export class UpdateMeRequestDto {
  @ApiPropertyOptional({ type: String, minLength: 2, maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  displayName?: string;

  @ApiPropertyOptional({ type: String, enum: ['en', 'it'] })
  @IsOptional()
  @IsIn(['en', 'it'])
  preferredLocale?: 'en' | 'it';

  @ApiPropertyOptional({
    type: Boolean,
    enum: [true],
    description: 'Self-declaration of being 18 or older; cannot be withdrawn',
  })
  @IsOptional()
  @IsBoolean()
  @Equals(true)
  adultDeclaration?: true;

  @ApiPropertyOptional({
    type: String,
    description:
      'Acknowledge the current terms/community rules/privacy version',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  acceptPolicyVersion?: string;
}

export class AuthSessionDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty({ type: String, enum: ['android', 'ios'] })
  platform: 'android' | 'ios';

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: string;

  @ApiProperty({ type: String, format: 'date-time' })
  lastUsedAt: string;

  @ApiProperty({ type: Boolean })
  current: boolean;
}

export class AuthSessionListDto {
  @ApiProperty({ type: [AuthSessionDto] })
  sessions: AuthSessionDto[];
}

export class IdentityDto {
  @ApiProperty({ type: String, enum: ['google', 'apple'] })
  provider: 'google' | 'apple';

  @ApiProperty({ type: String, format: 'date-time' })
  linkedAt: string;
}

export class IdentityListDto {
  @ApiProperty({ type: [IdentityDto] })
  identities: IdentityDto[];
}
