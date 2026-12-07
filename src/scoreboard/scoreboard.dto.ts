import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const GAME_STATUSES = ['in_progress', 'finished', 'void'] as const;
export const ADJUSTMENT_KINDS = ['life', 'poison', 'commander'] as const;
export const GAME_ACTIONS = [
  'finish',
  'draw',
  'reopen',
  'void',
  'startingLife',
] as const;
export const MEMBER_KINDS = ['user', 'guest', 'deleted'] as const;

// --------------------------------------------------------------- requests

export class GameMemberInputDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The host or an approved participant; exactly one of userId/guestId',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A guest of the session',
  })
  @IsOptional()
  @IsUUID()
  guestId?: string;
}

export class GameSideInputDto {
  @ApiPropertyOptional({
    maxLength: 40,
    description: 'Optional team name',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;

  @ApiProperty({ type: [GameMemberInputDto], minItems: 1, maxItems: 16 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => GameMemberInputDto)
  members: GameMemberInputDto[];
}

export class CreateGameRequestDto {
  @ApiProperty({
    type: [GameSideInputDto],
    minItems: 1,
    maxItems: 8,
    description: 'One side per life total; at most 16 people in all',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => GameSideInputDto)
  sides: GameSideInputDto[];

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 999,
    description: 'Defaults to the suggestion in ScoreboardDto.defaults',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  startingLife?: number;

  @ApiPropertyOptional({
    description: 'Track commander damage; defaults to the suggestion',
  })
  @IsOptional()
  @IsBoolean()
  commanderDamage?: boolean;
}

export class AdjustmentChangeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  sideId: string;

  @ApiProperty({ enum: ADJUSTMENT_KINDS })
  @IsIn(ADJUSTMENT_KINDS)
  kind: (typeof ADJUSTMENT_KINDS)[number];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Commander damage only: the member whose commander dealt it (another side)',
  })
  @IsOptional()
  @IsUUID()
  sourceMemberId?: string;

  @ApiProperty({
    minimum: -999,
    maximum: 999,
    description:
      'Signed change. Totals are kept within life -999..9999 and counters 0..99. Commander damage does not change life: send a life change too',
  })
  @IsInt()
  @Min(-999)
  @Max(999)
  delta: number;
}

export class AdjustGameRequestDto {
  @ApiProperty({
    description:
      'UUIDv7 generated once per batch; a replay returns the current game without applying it again',
  })
  @IsUUID()
  operationId: string;

  @ApiProperty({ type: [AdjustmentChangeDto], minItems: 1, maxItems: 20 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AdjustmentChangeDto)
  changes: AdjustmentChangeDto[];
}

export class PlacementInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  sideId: string;

  @ApiProperty({
    minimum: 1,
    maximum: 8,
    description: '1 = winner; ties share',
  })
  @IsInt()
  @Min(1)
  @Max(8)
  placement: number;
}

export class UpdateGameRequestDto {
  @ApiProperty({ description: 'Game version the user saw; stale returns 409' })
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @ApiProperty({
    enum: GAME_ACTIONS,
    description:
      'finish (winnerSideId or placements for every side), draw, reopen, void, or startingLife (before any adjustment)',
  })
  @IsIn(GAME_ACTIONS)
  action: (typeof GAME_ACTIONS)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  winnerSideId?: string;

  @ApiPropertyOptional({ type: [PlacementInputDto], maxItems: 8 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => PlacementInputDto)
  placements?: PlacementInputDto[];

  @ApiPropertyOptional({ minimum: 1, maximum: 999 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  startingLife?: number;
}

export class GuestRequestDto {
  @ApiProperty({ minLength: 2, maxLength: 40 })
  @IsString()
  @MaxLength(200)
  displayName: string;
}

// -------------------------------------------------------------- responses

export class GameMemberDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: MEMBER_KINDS }) kind: (typeof MEMBER_KINDS)[number];
  @ApiProperty({ type: String, nullable: true }) userId: string | null;
  @ApiProperty({ type: String, nullable: true }) guestId: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for a deleted account ("Deleted player")',
  })
  displayName: string | null;
}

export class CommanderDamageDto {
  @ApiProperty({ format: 'uuid' }) sourceMemberId: string;
  @ApiProperty({ minimum: 0, maximum: 99 }) amount: number;
}

export class GameSideDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() position: number;
  @ApiProperty({ type: String, nullable: true }) label: string | null;
  @ApiProperty() life: number;
  @ApiProperty() poison: number;
  @ApiProperty({ type: Number, nullable: true }) placement: number | null;
  @ApiProperty({ type: [GameMemberDto] }) members: GameMemberDto[];
  @ApiProperty({
    type: [CommanderDamageDto],
    description: 'Damage this side received, per source commander',
  })
  commanderDamage: CommanderDamageDto[];
}

export class GameDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() number: number;
  @ApiProperty({ enum: GAME_STATUSES }) status: (typeof GAME_STATUSES)[number];
  @ApiProperty() startingLife: number;
  @ApiProperty() commanderDamage: boolean;
  @ApiProperty({ description: 'True once any counter changed' })
  adjusted: boolean;
  @ApiProperty() version: number;
  @ApiProperty() startedAt: string;
  @ApiProperty({ type: String, nullable: true }) finishedAt: string | null;
  @ApiProperty({ type: [GameSideDto] }) sides: GameSideDto[];
}

export class ScoreboardPlayerDto {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) displayName: string | null;
  @ApiProperty() isHost: boolean;
}

export class SessionGuestDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() displayName: string;
  @ApiProperty({ description: 'Played a game: it can be renamed, not deleted' })
  inUse: boolean;
}

export class GameDefaultsDto {
  @ApiProperty() startingLife: number;
  @ApiProperty() commanderDamage: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'People per side by default (shared-life teams); null = one each',
  })
  teamSize: number | null;
}

export class SummaryRowDto {
  @ApiProperty({ type: String, nullable: true }) userId: string | null;
  @ApiProperty({ type: String, nullable: true }) guestId: string | null;
  @ApiProperty({ type: String, nullable: true }) displayName: string | null;
  @ApiProperty() played: number;
  @ApiProperty({ description: 'Placement 1, draws included' }) wins: number;
  @ApiProperty() averagePlacement: number;
}

export class ScoreboardDto {
  @ApiProperty({
    description:
      'False for a cancelled session or after the session end plus 24 hours: read-only',
  })
  canChange: boolean;
  @ApiProperty({ type: GameDefaultsDto }) defaults: GameDefaultsDto;
  @ApiProperty({
    type: [ScoreboardPlayerDto],
    description: 'People who can be put on a side: host and approved players',
  })
  players: ScoreboardPlayerDto[];
  @ApiProperty({ type: [SessionGuestDto] }) guests: SessionGuestDto[];
  @ApiProperty({ type: [GameDto] }) games: GameDto[];
  @ApiProperty({ type: [SummaryRowDto] }) summary: SummaryRowDto[];
}
