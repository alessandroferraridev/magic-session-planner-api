import { Module } from '@nestjs/common';
import { FormatsController } from './formats.controller.js';
import { FormatsService } from './formats.service.js';

/** Format catalogue reads, selection validation and suggestions (step 3). */
@Module({
  controllers: [FormatsController],
  providers: [FormatsService],
  exports: [FormatsService],
})
export class FormatsModule {}
