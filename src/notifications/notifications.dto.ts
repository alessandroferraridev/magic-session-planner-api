import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { OperationDto } from '../commands/operations.dto.js';
import { SessionCardDto } from '../sessions/sessions.dto.js';
import { NOTIFICATION_TYPES } from './notifications-store.js';

export class SessionProjectionDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: ['draft', 'published', 'cancelled', 'completed'] })
  lifecycle: string;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt: string;
  @ApiProperty() timezone: string;
  @ApiProperty({ type: String, nullable: true }) city: string | null;
  @ApiProperty() version: number;
  @ApiProperty() availableSeats: number;
}

export class NotificationDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty({ type: String, format: 'uuid' }) eventId: string;
  @ApiProperty({
    description:
      'Recipient revision of the latest change to this entry (creation or read acknowledgement)',
  })
  revision: number;
  @ApiProperty({ enum: NOTIFICATION_TYPES }) type: string;
  @ApiProperty({ type: SessionProjectionDto }) session: SessionProjectionDto;
  @ApiProperty({ type: String, nullable: true }) actorName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  readAt: string | null;
}

export class InboxPageDto {
  @ApiProperty({ type: [NotificationDto] }) items: NotificationDto[];
  @ApiProperty() unreadCount: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as `before` for the next (older) page',
  })
  nextCursor: string | null;
}

export class InboxQueryDto {
  @ApiPropertyOptional({ description: 'Cursor from a previous page' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class MarkReadDto {
  @ApiProperty({ enum: [true] })
  @Equals(true)
  read: true;
}

export class ReadResultDto {
  @ApiProperty({ type: NotificationDto }) notification: NotificationDto;
  @ApiProperty() unreadCount: number;
}

export class SnapshotDto {
  @ApiProperty({ type: String, format: 'date-time' }) serverTime: string;
  @ApiProperty({ type: String, format: 'uuid' }) userId: string;
  @ApiProperty({
    description:
      'Recipient watermark W: everything here reflects revisions ≤ W; events with a higher revision are newer',
  })
  watermark: number;
  @ApiProperty({
    type: [SessionCardDto],
    description: 'Active hosted games (drafts and published, not ended)',
  })
  hosted: SessionCardDto[];
  @ApiProperty({ type: [SessionCardDto], description: 'Pending requests' })
  requested: SessionCardDto[];
  @ApiProperty({ type: [SessionCardDto], description: 'Approved seats' })
  confirmed: SessionCardDto[];
  @ApiProperty({
    type: InboxPageDto,
    description: 'Up to 50 newest notifications',
  })
  inbox: InboxPageDto;
  @ApiProperty({
    type: [OperationDto],
    description:
      'Every unfinished command and up to 20 recent outcomes of your own commands',
  })
  operations: OperationDto[];
}
