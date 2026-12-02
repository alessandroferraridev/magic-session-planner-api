import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthProvidersDto } from './auth-providers.dto.js';
import { AuthProvidersService } from './auth-providers.service.js';

/** Public, non-personal: which sign-in buttons the app may show. */
@ApiTags('auth')
@Controller('auth/providers')
export class AuthProvidersController {
  constructor(private readonly providers: AuthProvidersService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    operationId: 'listAuthProviders',
    summary: 'Sign-in providers enabled in this deployment',
  })
  @ApiOkResponse({ type: AuthProvidersDto })
  list(): AuthProvidersDto {
    return this.providers.list();
  }
}
