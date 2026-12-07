import { Module } from '@nestjs/common';
import { ScoreboardController } from './scoreboard.controller.js';
import { ScoreboardService } from './scoreboard.service.js';

/** Session games and scoreboards (docs roadmap step 5c, scoreboard.md). */
@Module({
  controllers: [ScoreboardController],
  providers: [ScoreboardService],
})
export class ScoreboardModule {}
