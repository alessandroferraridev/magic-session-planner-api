import { DynamicModule, Module, type Provider } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { DatabaseModule } from '../database/database.module.js';
import { APPLE_CLIENT, createAppleClient } from './apple-client.js';
import { AUTH_CLOCK } from './auth-clock.js';
import { AuthProofsService } from './auth-proofs.service.js';
import { IdentityLinkService } from './identity-link.service.js';
import { AuthKeysService } from './auth-keys.service.js';
import { AuthProvidersController } from './auth-providers.controller.js';
import { AuthProvidersService } from './auth-providers.service.js';
import { AuthController, MeController } from './auth.controller.js';
import { AccessTokenGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { MeService } from './me.service.js';
import {
  PROVIDER_KEY_SETS,
  ProviderTokenVerifier,
  remoteProviderKeySets,
} from './provider-token-verifier.js';

export interface AuthModuleOptions {
  /** Test overrides (controlled issuer key sets, clock). Never set from configuration. */
  providers?: Provider[];
}

/** Sign-in, application sessions, profile and onboarding (roadmap step 2). */
@Module({})
export class AuthModule {
  static register(options: AuthModuleOptions = {}): DynamicModule {
    return {
      module: AuthModule,
      // Global so any feature module can use @Authenticated() without wiring.
      global: true,
      imports: [DatabaseModule],
      controllers: [AuthProvidersController, AuthController, MeController],
      providers: [
        { provide: PROVIDER_KEY_SETS, useFactory: remoteProviderKeySets },
        { provide: AUTH_CLOCK, useValue: () => new Date() },
        {
          provide: APPLE_CLIENT,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig) =>
            createAppleClient(config.auth.apple),
        },
        ...(options.providers ?? []),
        AuthProvidersService,
        AuthKeysService,
        ProviderTokenVerifier,
        AuthProofsService,
        AuthService,
        IdentityLinkService,
        MeService,
        AccessTokenGuard,
      ],
      exports: [
        DatabaseModule,
        AuthProvidersService,
        AuthKeysService,
        AuthProofsService,
        AuthService,
        AccessTokenGuard,
        AUTH_CLOCK,
      ],
    };
  }
}
