import { Module } from '@nestjs/common';
import { AuthProvidersController } from './auth-providers.controller.js';
import { AuthProvidersService } from './auth-providers.service.js';

/** Authentication module. Sign-in flows and sessions arrive in roadmap step 2. */
@Module({
  controllers: [AuthProvidersController],
  providers: [AuthProvidersService],
  exports: [AuthProvidersService],
})
export class AuthModule {}
