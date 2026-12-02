import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  CLIENTS,
  DEFINITION_KINDS,
  FAMILIES,
  GAME_MODES,
  HOST_FIELDS,
  LIFECYCLES,
  MEDIA,
  PLAY_INTENTS,
  REVIEW_STATUSES,
  STRUCTURES,
} from './catalogue/types.js';

export class LocalizedTextDto {
  @ApiProperty() en: string;
  @ApiProperty() it: string;
}

export class SourceReferenceDto {
  @ApiProperty() authority: string;
  @ApiPropertyOptional() url?: string;
}

export class ProfileGuidanceDto {
  @ApiPropertyOptional() mainDeckMin?: number;
  @ApiPropertyOptional() deckSizeExact?: number;
  @ApiPropertyOptional() singleton?: boolean;
  @ApiPropertyOptional({ enum: ['required', 'none'] })
  commander?: 'required' | 'none';
  @ApiPropertyOptional() startingLife?: number;
  @ApiPropertyOptional() pointsBudget?: number;
  @ApiPropertyOptional() restrictedList?: boolean;
}

export class LayoutRulesDto {
  @ApiProperty({ enum: GAME_MODES, isArray: true }) modes: string[];
  @ApiProperty({ enum: STRUCTURES, isArray: true }) structures: string[];
  @ApiPropertyOptional() playersPerGame?: number;
  @ApiPropertyOptional() teamSize?: number;
  @ApiProperty() allowsSolo: boolean;
}

export class RulesProfileDto {
  @ApiProperty() code: string;
  @ApiProperty({ type: LocalizedTextDto }) label: LocalizedTextDto;
  @ApiProperty({ enum: REVIEW_STATUSES }) reviewStatus: string;
  @ApiPropertyOptional({ description: 'ISO date the source was checked' })
  checkedAt?: string;
  @ApiPropertyOptional({ type: SourceReferenceDto })
  source?: SourceReferenceDto;
  @ApiProperty({ enum: MEDIA, isArray: true }) media: string[];
  @ApiPropertyOptional({ enum: CLIENTS, isArray: true }) clients?: string[];
  @ApiProperty({ type: ProfileGuidanceDto }) guidance: ProfileGuidanceDto;
  @ApiProperty({ type: LayoutRulesDto }) layout: LayoutRulesDto;
  @ApiProperty({
    enum: HOST_FIELDS,
    isArray: true,
    description: 'Setup the host must complete (see formatSelection schema)',
  })
  hostFields: string[];
}

export class ScheduledReviewDto {
  @ApiProperty() date: string;
  @ApiProperty() note: string;
}

export class FormatDefinitionDto {
  @ApiProperty() code: string;
  @ApiProperty({ enum: DEFINITION_KINDS }) kind: string;
  @ApiProperty({ type: LocalizedTextDto }) label: LocalizedTextDto;
  @ApiProperty({ enum: FAMILIES, isArray: true }) families: string[];
  @ApiProperty({ enum: LIFECYCLES }) lifecycle: string;
  @ApiPropertyOptional({ type: ScheduledReviewDto })
  scheduledReview?: ScheduledReviewDto;
  @ApiPropertyOptional({
    type: [String],
    description: 'Allowed base formats for a recipe ([] = any)',
  })
  baseCodes?: string[];
  @ApiProperty({ type: [RulesProfileDto] }) profiles: RulesProfileDto[];
}

export class AliasDto {
  @ApiProperty() alias: string;
  @ApiProperty({ type: [String] }) targets: string[];
  @ApiPropertyOptional({ enum: PLAY_INTENTS }) suggestedIntent?: string;
  @ApiPropertyOptional() note?: string;
}

export class HubCoverageDto {
  @ApiProperty() label: string;
  @ApiProperty({ type: [String] }) codes: string[];
}

export class AliasResolutionDto {
  @ApiProperty({ enum: ['exact', 'choice', 'none'] }) kind: string;
  @ApiPropertyOptional() code?: string;
  @ApiPropertyOptional({ type: [String] }) codes?: string[];
  @ApiPropertyOptional({ enum: PLAY_INTENTS }) suggestedIntent?: string;
  @ApiPropertyOptional() note?: string;
}

export class FormatCatalogueDto {
  @ApiProperty({ example: '2026-11-27.1' }) revision: string;
  @ApiProperty({ example: 1 }) schemaVersion: number;
  @ApiProperty({ type: [FormatDefinitionDto] }) formats: FormatDefinitionDto[];
  @ApiProperty({ type: [AliasDto] }) aliases: AliasDto[];
  @ApiProperty({ type: [HubCoverageDto] }) officialHub: HubCoverageDto[];
  @ApiPropertyOptional({
    type: AliasResolutionDto,
    description: 'Alias/name resolution of q, when given',
  })
  resolution?: AliasResolutionDto;
}

export class FormatQueryDto {
  @ApiPropertyOptional({ description: 'Name or alias (2-100 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: FAMILIES })
  @IsOptional()
  @IsIn(FAMILIES)
  family?: string;

  @ApiPropertyOptional({ enum: MEDIA })
  @IsOptional()
  @IsIn(MEDIA)
  medium?: string;

  @ApiPropertyOptional({ enum: LIFECYCLES })
  @IsOptional()
  @IsIn(LIFECYCLES)
  lifecycle?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class FormatRevisionDto {
  @ApiProperty() revision: string;
  @ApiProperty() schemaVersion: number;
  @ApiProperty({ type: FormatDefinitionDto }) format: FormatDefinitionDto;
}

export class FormatSuggestionRequestDto {
  @ApiProperty({ minLength: 2, maxLength: 80, example: 'Kitchen Table Cube' })
  @IsString()
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description: 'Plain-text source/authority reference (never fetched)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  authorityReference?: string;

  @ApiProperty({ minLength: 2, maxLength: 1000 })
  @IsString()
  @MaxLength(2000)
  rationale: string;
}

export class FormatSuggestionDto {
  @ApiProperty({ type: String, format: 'uuid' }) id: string;
  @ApiProperty({
    enum: ['pending', 'reviewing', 'accepted', 'rejected', 'expired'],
  })
  state: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt: string;
}
