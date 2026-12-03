import { ApiProperty } from '@nestjs/swagger';

/** Durable business command state (delivery-and-recovery.md). */
export class OperationDto {
  @ApiProperty({ type: String, format: 'uuid' }) operationId: string;
  @ApiProperty({ example: 'session.request' }) action: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  targetId: string | null;
  @ApiProperty({
    enum: ['prepared', 'queued', 'running', 'succeeded', 'rejected', 'expired'],
  })
  status: string;
  @ApiProperty({ description: 'Monotonic operation revision' })
  revision: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      "Actor's sync revision of the terminal outcome event (null until terminal)",
  })
  syncRevision: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  acceptedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time' })
  executionDeadlineAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'TABLE_FULL' })
  errorCode: string | null;
  @ApiProperty({
    type: Object,
    nullable: true,
    description: 'Safe result identifiers, e.g. sessionId and participationId',
  })
  result: Record<string, unknown> | null;
  @ApiProperty({ type: String, format: 'date-time' }) serverTime: string;
}
