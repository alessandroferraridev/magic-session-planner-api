import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  SessionCardDto,
  SessionCityDto,
  SessionHostDto,
} from '../sessions/sessions.dto.js';

const CODE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

export const DISCOVERY_LIMITS = {
  radiusKm: { min: 1, max: 100, default: 25 },
  pageSize: { max: 50, default: 20 },
  maxOffset: 1000,
  windowDays: { max: 90, default: 30 },
  facetValues: 20,
} as const;

/**
 * Current device position in the body, never in the URL (architecture.md
 * "Geographic search"). Request-body logging is off and latitude/longitude are
 * redacted from structured logs.
 */
export class DiscoverySearchRequestDto {
  @ApiProperty({ minimum: -90, maximum: 90, example: 45.4642 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  latitude: number;

  @ApiProperty({ minimum: -180, maximum: 180, example: 9.19 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  longitude: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @IsInt()
  @Min(DISCOVERY_LIMITS.radiusKm.min)
  @Max(DISCOVERY_LIMITS.radiusKm.max)
  radiusKm?: number;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Default and minimum: now',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAfter?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Default startsAfter + 30 days; window at most 90 days',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsBefore?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 16, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(16)
  minAvailableSeats?: number;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 20,
    description: 'Primary or base format codes (OR within the facet)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DISCOVERY_LIMITS.facetValues)
  @Matches(CODE, { each: true })
  formatCodes?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DISCOVERY_LIMITS.facetValues)
  @Matches(CODE, { each: true })
  families?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DISCOVERY_LIMITS.facetValues)
  @Matches(CODE, { each: true })
  modifierCodes?: string[];

  @ApiPropertyOptional({ enum: ['paper', 'device-play'], isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsIn(['paper', 'device-play'], { each: true })
  mediums?: ('paper' | 'device-play')[];

  @ApiPropertyOptional({
    enum: ['learning', 'casual', 'tuned', 'competitive'],
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(['learning', 'casual', 'tuned', 'competitive'], { each: true })
  playIntents?: ('learning' | 'casual' | 'tuned' | 'competitive')[];

  @ApiPropertyOptional({ type: [String], maxItems: 20, example: ['it'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DISCOVERY_LIMITS.facetValues)
  @IsString({ each: true })
  @Matches(LANGUAGE_TAG, { each: true })
  playLanguages?: string[];

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(DISCOVERY_LIMITS.pageSize.max)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(DISCOVERY_LIMITS.maxOffset)
  offset?: number;

  @ApiPropertyOptional({
    enum: ['en', 'it'],
    default: 'en',
    description: 'Language of the resolved city name',
  })
  @IsOptional()
  @IsIn(['en', 'it'])
  language?: 'en' | 'it';
}

/** Public card: city only, no venue, address, coordinates or distance. */
export class DiscoveryCardDto extends SessionCardDto {
  @ApiProperty({ type: SessionHostDto }) host: SessionHostDto;
  @ApiProperty({ example: 'it' }) playLanguage: string;
  @ApiProperty() version: number;
}

export class DiscoverySearchResponseDto {
  @ApiProperty({
    type: SessionCityDto,
    description: 'Canonical city resolved from the current position',
  })
  origin: SessionCityDto;
  @ApiProperty() radiusKm: number;
  @ApiProperty({ type: [DiscoveryCardDto] }) sessions: DiscoveryCardDto[];
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Offset of the next page, null on the last page',
  })
  nextOffset: number | null;
}
