import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import type { AuthProvidersDto } from './auth-providers.dto.js';
import {
  IDENTITY_PROVIDERS,
  isIdentityProviderId,
  type IdentityProviderDefinition,
} from './identity-providers.js';

@Injectable()
export class AuthProvidersService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  list(): AuthProvidersDto {
    return {
      providers: this.config.authProviders.map((id) => ({
        id,
        flows: { ...IDENTITY_PROVIDERS[id].flows },
      })),
    };
  }

  /**
   * Gate for every provider-specific auth route (step 2): unknown or
   * disabled providers are refused with a stable code before any work.
   */
  requireEnabled(provider: string): IdentityProviderDefinition {
    if (
      isIdentityProviderId(provider) &&
      this.config.authProviders.includes(provider)
    ) {
      return IDENTITY_PROVIDERS[provider];
    }
    throw new ApiException(
      ErrorCode.AUTH_PROVIDER_DISABLED,
      HttpStatus.FORBIDDEN,
      'This sign-in method is not available',
    );
  }
}
