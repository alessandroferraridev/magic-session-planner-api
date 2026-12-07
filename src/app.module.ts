import { DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { ApiExceptionFilter } from './common/errors/api-exception.filter.js';
import { buildLoggerParams } from './common/logging/logger-options.js';
import { APP_CONFIG, type AppConfig } from './config/app-config.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule, type AuthModuleOptions } from './auth/auth.module.js';
import { FormatsModule } from './formats/formats.module.js';
import {
  CommandsModule,
  type CommandsOptions,
} from './commands/commands.module.js';
import { AccountModule } from './account/account.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PushModule, type PushOptions } from './push/push.module.js';
import { ScoreboardModule } from './scoreboard/scoreboard.module.js';
import { SessionsModule } from './sessions/sessions.module.js';
import {
  PlacesModule,
  type PlacesModuleOptions,
} from './places/places.module.js';
import { WorkflowModule } from '@workflow/nest';
import {
  DiagnosticsModule,
  type DiagnosticsOptions,
} from './diagnostics/diagnostics.module.js';

export interface AppModuleOptions {
  auth?: AuthModuleOptions;
  places?: PlacesModuleOptions;
  diagnostics?: DiagnosticsOptions;
  commands?: CommandsOptions;
  push?: PushOptions;
  /**
   * Workflow queue/step routes. Default: on, except APP_ENV=test where
   * commands run in-process.
   */
  workflowRuntime?: boolean;
}

@Global()
@Module({})
class AppConfigModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppConfigModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}

/**
 * Root module. Configuration is validated before the module is built and
 * passed in explicitly, so tests can compose the application with their own
 * isolated settings. Feature modules (auth, sessions, ...) are added in later
 * roadmap steps.
 */
@Module({})
export class AppModule {
  static register(
    config: AppConfig,
    options: AppModuleOptions = {},
  ): DynamicModule {
    const probe = config.commands.probeEnabled;
    return {
      module: AppModule,
      imports: [
        AppConfigModule.register(config),
        LoggerModule.forRoot(buildLoggerParams(config)),
        HealthModule,
        AuthModule.register(options.auth),
        PlacesModule.register(options.places),
        FormatsModule,
        CommandsModule.register(options.commands),
        PushModule.register(options.push),
        SessionsModule,
        ScoreboardModule,
        NotificationsModule,
        AccountModule,
        ...(probe ? [DiagnosticsModule.register(options.diagnostics)] : []),
        // Workflow queue/step routes (.well-known/workflow/v1) for durable
        // business commands. Tests run the same steps in-process instead.
        ...((options.workflowRuntime ?? config.appEnv !== 'test')
          ? [WorkflowModule.forRoot()]
          : []),
      ],
      providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
    };
  }
}
