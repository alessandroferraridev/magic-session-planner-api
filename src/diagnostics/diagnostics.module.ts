import { DynamicModule, Module, type Provider } from '@nestjs/common';
import {
  COMMAND_CLOCK,
  COMMAND_STARTER,
  COMMAND_WAIT_MS,
  DEFAULT_WAIT_MS,
  WorkflowCommandStarter,
} from '../commands/command-starter.js';
import { DatabaseModule } from '../database/database.module.js';
import { CommandProbeController } from './command-probe.controller.js';
import { CommandProbeService } from './command-probe.service.js';

export interface DiagnosticsOptions {
  /** Overrides for tests: in-process starter, clock and wait window. */
  providers?: Provider[];
}

@Module({})
export class DiagnosticsModule {
  static register(options: DiagnosticsOptions = {}): DynamicModule {
    return {
      module: DiagnosticsModule,
      imports: [DatabaseModule],
      controllers: [CommandProbeController],
      providers: [
        { provide: COMMAND_STARTER, useClass: WorkflowCommandStarter },
        { provide: COMMAND_CLOCK, useValue: () => new Date() },
        { provide: COMMAND_WAIT_MS, useValue: DEFAULT_WAIT_MS },
        ...(options.providers ?? []),
        CommandProbeService,
      ],
    };
  }
}
