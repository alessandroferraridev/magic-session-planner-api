import { Module } from '@nestjs/common';
import { AccountController } from './account.controller.js';
import { AccountService } from './account.service.js';

/** Own account deletion (roadmap step 5); auth services come from the global AuthModule. */
@Module({
  controllers: [AccountController],
  providers: [AccountService],
})
export class AccountModule {}
