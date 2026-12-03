import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SessionDto, SlotViewDto } from './sessions.dto.js';

export class SlotDto {
  @ApiProperty({ minimum: 1, maximum: 16 })
  @IsInt()
  @Min(1)
  @Max(16)
  groupIndex: number;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 8, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8)
  teamIndex?: number | null;

  @ApiPropertyOptional({ type: String, maxLength: 40, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  role?: string | null;
}

export class RequestSeatDto {
  @ApiProperty({
    description: 'Session version the player saw; stale details return 409',
  })
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 16,
    description: 'Preference only; the host decides the assignment',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(16)
  preferredGroupIndex?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 8 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8)
  preferredTeamIndex?: number;

  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  preferredRole?: string;
}

export class DecideRequestDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision: 'approve' | 'reject';

  @ApiProperty()
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiPropertyOptional({
    type: SlotDto,
    description:
      'Approve only: place the player in this slot. Without it the player gets their preference when it fits, otherwise the first free slot.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SlotDto)
  assignment?: SlotDto;
}

export class AssignmentRequestDto extends SlotDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  expectedVersion: number;
}

export class ParticipantDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty({ type: String, format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) displayName: string | null;
  @ApiProperty({ enum: ['pending', 'approved'] }) status: string;
  @ApiProperty() isHost: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) requestedAt: string;
  @ApiProperty({
    type: SlotViewDto,
    nullable: true,
    description: 'Host only: the requested group/team/role',
  })
  preference: SlotViewDto | null;
  @ApiProperty({ type: SlotViewDto, nullable: true })
  assignment: SlotViewDto | null;
}

export class ParticipantListDto {
  @ApiProperty({ enum: ['host', 'participant'] }) viewerRole: string;
  @ApiProperty({
    type: [ParticipantDto],
    description:
      'Host: pending requests (oldest first) then approved players. Approved players: approved players only.',
  })
  participants: ParticipantDto[];
}

export class ParticipationResultDto {
  @ApiProperty({ type: ParticipantDto }) participation: ParticipantDto;
  @ApiProperty({ type: SessionDto }) session: SessionDto;
}
