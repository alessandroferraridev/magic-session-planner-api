import { DynamicModule, Global, Module, type Provider } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { DatabaseModule } from '../database/database.module.js';
import {
  COMMAND_CLOCK,
  COMMAND_STARTER,
  COMMAND_WAIT_MS,
  DEFAULT_WAIT_MS,
  WorkflowCommandStarter,
} from './command-starter.js';
import { InProcessCommandStarter } from './in-process-starter.js';
import { OperationsController } from './operations.controller.js';
import { UserCommandsService } from './user-commands.service.js';

export interface CommandsOptions {
  /** Overrides for tests: starter, clock and wait window. */
  providers?: Provider[];
}

/**
 * Durable business commands. Staging and production start Vercel Workflow
 * runs; APP_ENV=test (HTTP suites, device E2E server) runs the same steps
 * in-process, so no test configuration can reach a deployed environment.
 */
@Global()
@Module({})
export class CommandsModule {
  static register(options: CommandsOptions = {}): DynamicModule {
    return {
      module: CommandsModule,
      imports: [DatabaseModule],
      controllers: [OperationsController],
      providers: [
        InProcessCommandStarter,
        {
          provide: COMMAND_STARTER,
          inject: [APP_CONFIG, InProcessCommandStarter],
          useFactory: (
            config: AppConfig,
            inProcess: InProcessCommandStarter,
          ) =>
            config.appEnv === 'test' ? inProcess : new WorkflowCommandStarter(),
        },
        { provide: COMMAND_CLOCK, useValue: () => new Date() },
        { provide: COMMAND_WAIT_MS, useValue: DEFAULT_WAIT_MS },
        ...(options.providers ?? []),
        UserCommandsService,
      ],
      exports: [UserCommandsService, COMMAND_STARTER, COMMAND_CLOCK],
    };
  }
}
