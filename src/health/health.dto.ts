import { ApiProperty } from '@nestjs/swagger';

export class LivenessDto {
  @ApiProperty({ enum: ['ok'], example: 'ok' })
  status: 'ok';
}

export class ReadinessChecksDto {
  @ApiProperty({
    enum: ['up', 'down'],
    description: 'Database reachable and PostGIS installed',
  })
  database: 'up' | 'down';

  @ApiProperty({
    enum: ['current', 'pending', 'unknown'],
    description: 'Whether every migration known to this build is applied',
  })
  schema: 'current' | 'pending' | 'unknown';
}

export class ReadinessDto {
  @ApiProperty({ enum: ['ok', 'unavailable'], example: 'ok' })
  status: 'ok' | 'unavailable';

  @ApiProperty({ type: ReadinessChecksDto })
  checks: ReadinessChecksDto;
}
