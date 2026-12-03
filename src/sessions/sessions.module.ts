import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  COMPLETION_SCHEDULER,
  RecordingCompletionScheduler,
  WorkflowCompletionScheduler,
} from './completion-scheduler.js';
import { BlocksController } from './blocks.controller.js';
import { BlocksService } from './blocks.service.js';
import { ParticipationController } from './participation.controller.js';
import { ParticipationService } from './participation.service.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

/** Hosted sessions (step 3) and seat requests/approvals (step 5). */
@Module({
  controllers: [SessionsController, ParticipationController, BlocksController],
  providers: [
    {
      // Staging/production: a durable Workflow run per schedule; tests record.
      provide: COMPLETION_SCHEDULER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        config.appEnv === 'test'
          ? new RecordingCompletionScheduler()
          : new WorkflowCompletionScheduler(),
    },
    SessionsService,
    ParticipationService,
    BlocksService,
  ],
})
export class SessionsModule {}
