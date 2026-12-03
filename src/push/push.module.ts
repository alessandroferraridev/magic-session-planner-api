import { DynamicModule, Global, Module, type Provider } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { DatabaseModule } from '../database/database.module.js';
import {
  InProcessPushDispatcher,
  PUSH_DISPATCHER,
  PUSH_TRANSPORT,
  RecordingPushTransport,
  WorkflowPushDispatcher,
} from './push-dispatcher.js';
import { PushDevicesController } from './push-devices.controller.js';
import { PushDevicesService } from './push-devices.service.js';

export interface PushOptions {
  /** Overrides for tests: transport or dispatcher. */
  providers?: Provider[];
}

/**
 * Push devices and delivery. Staging and production start one Workflow run
 * per committed change and send through Expo; APP_ENV=test runs the same
 * delivery steps in-process through a recording transport.
 */
@Global()
@Module({})
export class PushModule {
  static register(options: PushOptions = {}): DynamicModule {
    return {
      module: PushModule,
      imports: [DatabaseModule],
      controllers: [PushDevicesController],
      providers: [
        { provide: PUSH_TRANSPORT, useValue: new RecordingPushTransport() },
        InProcessPushDispatcher,
        {
          provide: PUSH_DISPATCHER,
          inject: [APP_CONFIG, InProcessPushDispatcher],
          useFactory: (
            config: AppConfig,
            inProcess: InProcessPushDispatcher,
          ) =>
            config.appEnv === 'test' ? inProcess : new WorkflowPushDispatcher(),
        },
        ...(options.providers ?? []),
        PushDevicesService,
      ],
      exports: [PUSH_DISPATCHER, PUSH_TRANSPORT],
    };
  }
}
