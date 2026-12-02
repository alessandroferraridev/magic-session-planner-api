import { DynamicModule, Module, type Provider } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { createGeocoder, GEOCODER } from './geocoder.js';
import { PlacesController } from './places.controller.js';
import { PlacesService } from './places.service.js';

export interface PlacesModuleOptions {
  /** Test overrides (controlled geocoder). Never set from configuration. */
  providers?: Provider[];
}

/** Address lookup, canonical cities and saved venues (roadmap step 3). */
@Module({})
export class PlacesModule {
  static register(options: PlacesModuleOptions = {}): DynamicModule {
    return {
      module: PlacesModule,
      controllers: [PlacesController],
      providers: [
        {
          provide: GEOCODER,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig) =>
            createGeocoder(config.places.geoapifyApiKey),
        },
        ...(options.providers ?? []),
        PlacesService,
      ],
      exports: [GEOCODER],
    };
  }
}
