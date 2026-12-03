import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class CommandProbeRequestDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 20000,
    default: 0,
    description: 'Simulated work before the commit, in milliseconds',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20000)
  delayMs: number = 0;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 3,
    default: 0,
    description: 'Number of initial step attempts that crash before committing',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  failAttempts: number = 0;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Crash once right after the commit, before the step reports success',
  })
  @IsOptional()
  @IsBoolean()
  failAfterCommit: boolean = false;

  @ApiPropertyOptional({
    type: String,
    enum: ['succeed', 'reject'],
    default: 'succeed',
  })
  @IsOptional()
  @IsIn(['succeed', 'reject'])
  outcome: 'succeed' | 'reject' = 'succeed';
}

export class CommandOperationDto {
  @ApiProperty({ type: String, format: 'uuid' })
  operationId: string;

  @ApiProperty({
    type: String,
    enum: ['prepared', 'queued', 'running', 'succeeded', 'rejected', 'expired'],
  })
  status: string;

  @ApiProperty({ type: Number, description: 'Monotonic operation revision' })
  revision: number;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  acceptedAt: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  executionDeadlineAt: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  completedAt: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'OPERATION_EXPIRED',
  })
  errorCode: string | null;

  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description: 'Safe result identifiers',
    example: { effectId: '0b5d8a52-4c1f-4c53-9c4d-6f2f1a0b7c11' },
  })
  result: Record<string, unknown> | null;

  @ApiProperty({ type: String, format: 'date-time' })
  serverTime: string;
}
