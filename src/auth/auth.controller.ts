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
  Redirect,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiExcludeEndpoint,
  ApiNotFoundResponse,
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
  AppleCallbackDto,
  AppleNotificationDto,
  AuthCompleteRequestDto,
  AuthExchangeRequestDto,
  IdentityChangeRequestDto,
  IdentityStartRequestDto,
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
import { IdentityLinkService } from './identity-link.service.js';
import { MeService } from './me.service.js';

const providerParam = ApiParam({ name: 'provider', enum: ['google', 'apple'] });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('complete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'completeBrowserSignIn',
    summary:
      'Redeem the one-time browser completion code (Apple on Android) with the app-held verifier',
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
  complete(
    @Body() body: AuthCompleteRequestDto,
    @Req() req: Request,
  ): Promise<AuthTokensDto> {
    return this.auth.complete(body, req.ip ?? 'unknown');
  }

  /** Apple form-post return; answers with a 303 to the fixed app route. */
  @Post('apple/callback')
  @Redirect(undefined, 303)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiExcludeEndpoint()
  async appleCallback(
    @Body() body: AppleCallbackDto,
    @Req() req: Request,
  ): Promise<{ url: string }> {
    return { url: await this.auth.appleCallback(body, req.ip ?? 'unknown') };
  }

  @Post('apple/notifications')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'appleServerNotification',
    summary:
      'Apple-signed server-to-server account events (no application credential)',
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorDto,
    description: 'PROVIDER_CREDENTIAL_INVALID',
  })
  async appleNotifications(
    @Body() body: AppleNotificationDto,
  ): Promise<Record<string, never>> {
    await this.auth.handleAppleNotification(body.payload);
    return {};
  }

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
  constructor(
    private readonly me: MeService,
    private readonly links: IdentityLinkService,
  ) {}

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

  @Post('identities/:provider/start')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @providerParam
  @ApiOperation({
    operationId: 'startIdentityChange',
    summary:
      'Create the single-use transaction for linking or unlinking a provider',
  })
  @ApiOkResponse({ type: AuthStartResponseDto })
  startIdentityChange(
    @CurrentAuth() auth: AuthContext,
    @Param('provider') provider: string,
    @Body() body: IdentityStartRequestDto,
    @Req() req: Request,
  ): Promise<AuthStartResponseDto> {
    return this.links.start(auth.userId, provider, body, req.ip ?? 'unknown');
  }

  @Post('identities/:provider/link')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @providerParam
  @ApiOperation({
    operationId: 'linkIdentity',
    summary:
      'Link a provider with fresh proofs of the current and the new identity',
  })
  @ApiOkResponse({ type: IdentityListDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'IDENTITY_ALREADY_LINKED or PROVIDER_ALREADY_LINKED',
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorDto,
    description: 'PROVIDER_CREDENTIAL_INVALID',
  })
  @ApiTooManyRequestsResponse({
    type: ApiErrorDto,
    description: 'RATE_LIMITED',
  })
  link(
    @CurrentAuth() auth: AuthContext,
    @Param('provider') provider: string,
    @Body() body: IdentityChangeRequestDto,
  ): Promise<IdentityListDto> {
    return this.links.link(auth.userId, provider, body);
  }

  @Delete('identities/:provider')
  @HttpCode(204)
  @providerParam
  @ApiOperation({
    operationId: 'unlinkIdentity',
    summary:
      'Unlink a provider with a fresh proof of the remaining one; revokes every session',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({
    type: ApiErrorDto,
    description: 'IDENTITY_NOT_LINKED',
  })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'LAST_IDENTITY' })
  @ApiUnauthorizedResponse({
    type: ApiErrorDto,
    description: 'PROVIDER_CREDENTIAL_INVALID',
  })
  unlink(
    @CurrentAuth() auth: AuthContext,
    @Param('provider') provider: string,
    @Body() body: IdentityChangeRequestDto,
  ): Promise<void> {
    return this.links.unlink(auth.userId, provider, body);
  }
}
