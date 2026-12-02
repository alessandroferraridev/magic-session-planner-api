import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrorDto } from '../common/errors/api-error.js';
import {
  AuthExchangeRequestDto,
  AuthSessionListDto,
  AuthStartRequestDto,
  AuthStartResponseDto,
  AuthTokensDto,
  IdentityListDto,
  MeDto,
  RefreshRequestDto,
  UpdateMeRequestDto,
} from './auth.dto.js';
import {
  AllowIncompleteOnboarding,
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { MeService } from './me.service.js';

const providerParam = ApiParam({ name: 'provider', enum: ['google', 'apple'] });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post(':provider/start')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @providerParam
  @ApiOperation({
    operationId: 'startSignIn',
    summary: 'Create a single-use sign-in transaction and nonce',
  })
  @ApiOkResponse({ type: AuthStartResponseDto })
  @ApiTooManyRequestsResponse({
    type: ApiErrorDto,
    description: 'RATE_LIMITED with Retry-After',
  })
  start(
    @Param('provider') provider: string,
    @Body() body: AuthStartRequestDto,
    @Req() req: Request,
  ): Promise<AuthStartResponseDto> {
    return this.auth.start(provider, body, req.ip ?? 'unknown');
  }

  @Post(':provider/exchange')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @providerParam
  @ApiOperation({
    operationId: 'exchangeSignIn',
    summary:
      'Verify the provider ID token for a transaction and issue the application session',
  })
  @ApiOkResponse({ type: AuthTokensDto })
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description: 'AUTH_TRANSACTION_INVALID',
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorDto,
    description: 'PROVIDER_CREDENTIAL_INVALID',
  })
  exchange(
    @Param('provider') provider: string,
    @Body() body: AuthExchangeRequestDto,
    @Req() req: Request,
  ): Promise<AuthTokensDto> {
    return this.auth.exchange(provider, body, req.ip ?? 'unknown');
  }

  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshSession',
    summary: 'Rotate the refresh token and issue a new access token',
  })
  @ApiOkResponse({ type: AuthTokensDto })
  @ApiUnauthorizedResponse({
    type: ApiErrorDto,
    description: 'REFRESH_TOKEN_INVALID (reuse revokes the session)',
  })
  refresh(@Body() body: RefreshRequestDto): Promise<AuthTokensDto> {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  @Authenticated()
  @AllowIncompleteOnboarding()
  @ApiOperation({
    operationId: 'logout',
    summary: 'Revoke the current session immediately',
  })
  @ApiNoContentResponse()
  logout(@CurrentAuth() auth: AuthContext): Promise<void> {
    return this.auth.logout(auth.sessionId);
  }

  @Post('logout-all')
  @HttpCode(204)
  @Authenticated()
  @AllowIncompleteOnboarding()
  @ApiOperation({
    operationId: 'logoutAll',
    summary: 'Revoke every session of the current user',
  })
  @ApiNoContentResponse()
  logoutAll(@CurrentAuth() auth: AuthContext): Promise<void> {
    return this.auth.logoutAll(auth.userId);
  }
}

@ApiTags('me')
@Controller('me')
@Authenticated()
@AllowIncompleteOnboarding()
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getMe',
    summary: 'Own profile, preferences and onboarding state',
  })
  @ApiOkResponse({ type: MeDto })
  get(@CurrentAuth() auth: AuthContext): Promise<MeDto> {
    return this.me.get(auth.userId);
  }

  @Patch()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'updateMe',
    summary:
      'Update profile/locale and complete the 18+ declaration and policy acknowledgement',
  })
  @ApiOkResponse({ type: MeDto })
  update(
    @CurrentAuth() auth: AuthContext,
    @Body() body: UpdateMeRequestDto,
  ): Promise<MeDto> {
    return this.me.update(auth.userId, body);
  }

  @Get('auth-sessions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listAuthSessions',
    summary: 'Own active devices/sessions',
  })
  @ApiOkResponse({ type: AuthSessionListDto })
  sessions(@CurrentAuth() auth: AuthContext): Promise<AuthSessionListDto> {
    return this.me.sessions(auth.userId, auth.sessionId);
  }

  @Delete('auth-sessions/:id')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'revokeAuthSession',
    summary: 'Revoke one owned session immediately',
  })
  @ApiNoContentResponse()
  revoke(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    return this.me.revokeSession(auth.userId, id);
  }

  @Get('identities')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listIdentities',
    summary: 'Linked sign-in providers, without credentials',
  })
  @ApiOkResponse({ type: IdentityListDto })
  identities(@CurrentAuth() auth: AuthContext): Promise<IdentityListDto> {
    return this.me.identities(auth.userId);
  }
}
