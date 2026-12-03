import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const FORMAT_SELECTION_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  description:
    'Typed format selection (formats.md "Session format selection"); validated against the catalogue revision and profile host fields. Max 8 KiB.',
} as const;

export class CreateSessionRequestDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  venueId: string;

  @ApiProperty({ minLength: 3, maxLength: 80 })
  @IsString()
  @MaxLength(400)
  title: string;

  @ApiPropertyOptional({ type: String, maxLength: 2000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  description?: string | null;

  @ApiProperty({
    maxLength: 35,
    example: 'it',
    description: 'BCP 47 language of play, independent of the app locale',
  })
  @IsString()
  @MaxLength(35)
  playLanguage: string;

  @ApiPropertyOptional({ type: String, maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  playStyleNotes?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  accessibilityNotes?: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsISO8601({ strict: true })
  endsAt: string;

  @ApiProperty({
    minimum: 1,
    maximum: 16,
    description: 'Humans over the whole session, including a playing host',
  })
  @IsInt()
  @Min(1)
  @Max(16)
  capacity: number;

  @ApiPropertyOptional({
    default: true,
    description: 'Whether the host takes one of the seats',
  })
  @IsOptional()
  @IsBoolean()
  hostParticipates?: boolean;

  @ApiProperty(FORMAT_SELECTION_SCHEMA)
  @IsObject()
  formatSelection: Record<string, unknown>;
}

export class UpdateSessionRequestDto {
  @ApiProperty({ description: 'Session version the edit is based on' })
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  venueId?: string;

  @ApiPropertyOptional({ minLength: 3, maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  title?: string;

  @ApiPropertyOptional({ type: String, maxLength: 2000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  description?: string | null;

  @ApiPropertyOptional({ maxLength: 35 })
  @IsOptional()
  @IsString()
  @MaxLength(35)
  playLanguage?: string;

  @ApiPropertyOptional({ type: String, maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  playStyleNotes?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  accessibilityNotes?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 16 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(16)
  capacity?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  hostParticipates?: boolean;

  @ApiPropertyOptional(FORMAT_SELECTION_SCHEMA)
  @IsOptional()
  @IsObject()
  formatSelection?: Record<string, unknown>;
}

export class SessionVersionRequestDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  expectedVersion: number;
}

export class CancelSessionRequestDto {
  @ApiPropertyOptional({
    description:
      'Optional: cancellation is a safety action applied to the latest state',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

export class SessionCityDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ example: 'IT' }) countryCode: string;
}

export class SessionHostDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty({ type: String, nullable: true }) displayName: string | null;
}

export class SessionVenueDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  id: string | null;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['public_space', 'private_home'] }) category: string;
}

export class FormatSummaryDto {
  @ApiProperty() formatCode: string;
  @ApiProperty() profileCode: string;
  @ApiProperty() formatRevision: string;
  @ApiProperty({ type: String, nullable: true }) baseCode: string | null;
  @ApiProperty({ type: [String] }) modifierCodes: string[];
  @ApiProperty({ type: [String] }) families: string[];
  @ApiProperty({ enum: ['paper', 'device-play'] }) medium: string;
  @ApiProperty({ enum: ['learning', 'casual', 'tuned', 'competitive'] })
  playIntent: string;
  @ApiProperty({ type: String, nullable: true }) customLabel: string | null;
  @ApiProperty({ type: Number, nullable: true }) targetBracket: number | null;
}

export class SlotTeamDto {
  @ApiProperty() index: number;
  @ApiProperty() size: number;
}

export class SlotRoleDto {
  @ApiProperty() role: string;
  @ApiProperty() perGame: number;
}

export class SessionGroupDto {
  @ApiProperty() index: number;
  @ApiProperty() size: number;
  @ApiProperty({ type: [SlotTeamDto] }) teams: SlotTeamDto[];
  @ApiProperty({ type: [SlotRoleDto] }) roles: SlotRoleDto[];
  @ApiProperty({ description: 'Approved players assigned to this group' })
  assigned: number;
  @ApiProperty({ enum: ['waiting-for-players', 'needs-assignments', 'ready'] })
  readiness: string;
}

export class SlotViewDto {
  @ApiProperty() groupIndex: number;
  @ApiProperty({ type: Number, nullable: true }) teamIndex: number | null;
  @ApiProperty({ type: String, nullable: true }) role: string | null;
}

export class OwnParticipationDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['pending', 'approved', 'rejected', 'withdrawn'] })
  status: string;
  @ApiProperty({ type: String, format: 'date-time' }) requestedAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  decidedAt: string | null;
  @ApiProperty({ type: SlotViewDto, nullable: true })
  assignment: SlotViewDto | null;
}

export class SessionCardDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: ['draft', 'published', 'cancelled', 'completed'] })
  lifecycle: string;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) endsAt: string;
  @ApiProperty({ example: 'Europe/Rome' }) timezone: string;
  @ApiProperty({ type: SessionCityDto, nullable: true })
  city: SessionCityDto | null;
  @ApiProperty() capacity: number;
  @ApiProperty({ description: 'Approved players, including a playing host' })
  confirmedPlayers: number;
  @ApiProperty({ description: 'capacity − confirmedPlayers' })
  availableSeats: number;
  @ApiProperty() hostParticipates: boolean;
  @ApiProperty({ type: FormatSummaryDto }) format: FormatSummaryDto;
  @ApiProperty({ enum: ['host', 'participant', 'requester', 'visitor'] })
  viewerRole: string;
}

export class SessionDto extends SessionCardDto {
  @ApiProperty() version: number;
  @ApiProperty({ type: SessionHostDto }) host: SessionHostDto;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty() playLanguage: string;
  @ApiProperty({ type: String, nullable: true }) playStyleNotes: string | null;
  @ApiProperty({ type: String, nullable: true }) accessibilityNotes:
    string | null;
  @ApiProperty({
    type: SessionVenueDto,
    nullable: true,
    description: 'Host only; never the address (see /location)',
  })
  venue: SessionVenueDto | null;
  @ApiProperty(FORMAT_SELECTION_SCHEMA)
  formatSelection: Record<string, unknown>;
  @ApiProperty({ type: [SessionGroupDto] }) groups: SessionGroupDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['HOST_CANCELLED', 'HOST_UNAVAILABLE'],
  })
  cancelReason: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  publishedAt: string | null;
  @ApiProperty({
    type: OwnParticipationDto,
    nullable: true,
    description:
      'The viewer\x27s own seat request in this game, if any (the host\x27s own seat included)',
  })
  ownParticipation: OwnParticipationDto | null;
}

export class SessionListDto {
  @ApiProperty({ type: [SessionCardDto] }) sessions: SessionCardDto[];
}

export class SessionLocationDto {
  @ApiProperty() venueName: string;
  @ApiProperty({ enum: ['public_space', 'private_home'] })
  venueCategory: string;
  @ApiProperty() address: string;
  @ApiProperty() latitude: number;
  @ApiProperty() longitude: number;
}

export class MySessionsQueryDto {
  @ApiPropertyOptional({
    enum: ['hosted', 'requested', 'confirmed'],
    default: 'hosted',
  })
  @IsOptional()
  @IsIn(['hosted', 'requested', 'confirmed'])
  role?: 'hosted' | 'requested' | 'confirmed';

  @ApiPropertyOptional({ enum: ['active', 'history'], default: 'active' })
  @IsOptional()
  @IsIn(['active', 'history'])
  status?: 'active' | 'history';
}
