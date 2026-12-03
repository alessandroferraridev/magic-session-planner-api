import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  AllowIncompleteOnboarding,
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../auth/auth.guard.js';
import { AuthStartRequestDto, AuthStartResponseDto } from '../auth/auth.dto.js';
import { ApiErrorDto } from '../common/errors/api-error.js';
import { DeleteAccountRequestDto, DeletionResultDto } from './account.dto.js';
import { AccountService } from './account.service.js';

@ApiTags('me')
@Controller('me')
@Authenticated()
@AllowIncompleteOnboarding()
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @Post('deletion/:provider/start')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'provider', enum: ['google', 'apple'] })
  @ApiOperation({
    operationId: 'startAccountDeletion',
    summary:
      'Create the single-use transaction for proving a linked provider before deleting the account',
  })
  @ApiOkResponse({ type: AuthStartResponseDto })
  start(
    @CurrentAuth() auth: AuthContext,
    @Param('provider') provider: string,
    @Body() body: AuthStartRequestDto,
    @Req() req: Request,
  ): Promise<AuthStartResponseDto> {
    return this.account.start(auth.userId, provider, body, req.ip ?? 'unknown');
  }

  @Delete()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'deleteAccount',
    summary:
      'Delete your account with a fresh proof issued within five minutes. In one transaction: access and push are revoked, your active games are cancelled and your seats elsewhere released. Personal data is purged afterwards.',
  })
  @ApiOkResponse({ type: DeletionResultDto })
  @ApiUnauthorizedResponse({
    type: ApiErrorDto,
    description: 'PROVIDER_CREDENTIAL_INVALID',
  })
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description: 'AUTH_TRANSACTION_INVALID or VALIDATION_FAILED',
  })
  @ApiForbiddenResponse({
    type: ApiErrorDto,
    description: 'ACCOUNT_UNAVAILABLE',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  delete(
    @CurrentAuth() auth: AuthContext,
    @Body() body: DeleteAccountRequestDto,
  ): Promise<DeletionResultDto> {
    return this.account.delete(auth.userId, body);
  }
}
