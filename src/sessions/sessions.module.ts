import { Module } from '@nestjs/common';
import { ParticipationController } from './participation.controller.js';
import { ParticipationService } from './participation.service.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

/** Hosted sessions (step 3) and seat requests/approvals (step 5). */
@Module({
  controllers: [SessionsController, ParticipationController],
  providers: [SessionsService, ParticipationService],
})
export class SessionsModule {}
