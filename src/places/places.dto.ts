import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export const VENUE_CATEGORIES = ['public_space', 'private_home'] as const;
export type VenueCategory = (typeof VENUE_CATEGORIES)[number];
const LANGUAGES = ['en', 'it'] as const;

export class LocationSearchRequestDto {
  @ApiProperty({
    description:
      'Address text in any international format (3-200 characters). Sent in the body, never logged.',
    example: 'Via Roma 1, Milano',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  query: string;

  @ApiPropertyOptional({ enum: LANGUAGES, default: 'en' })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: (typeof LANGUAGES)[number];
}

export class AddressCandidateDto {
  @ApiProperty({ example: 'Via Roma 1, 20121 Milan, Italy' })
  address: string;

  @ApiProperty({ example: 45.4642 })
  latitude: number;

  @ApiProperty({ example: 9.19 })
  longitude: number;

  @ApiProperty({ type: String, nullable: true, example: 'IT' })
  countryCode: string | null;
}

export class LocationSearchResponseDto {
  @ApiProperty({ type: [AddressCandidateDto], maxItems: 5 })
  results: AddressCandidateDto[];
}

export class CityDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Milan' })
  name: string;

  @ApiProperty({ example: 'IT' })
  countryCode: string;
}

export class CreateVenueRequestDto {
  @ApiProperty({ minLength: 2, maxLength: 80, example: 'Corner Game Store' })
  @IsString()
  @MaxLength(200)
  name: string;

  @ApiProperty({
    enum: VENUE_CATEGORIES,
    description:
      'Descriptive only: the exact location is protected equally for both.',
  })
  @IsIn(VENUE_CATEGORIES)
  category: VenueCategory;

  @ApiProperty({
    maxLength: 500,
    description: 'Exact address as the host wants approved players to see it.',
  })
  @IsString()
  @MaxLength(1000)
  address: string;

  @ApiProperty({
    description:
      'Exact point (from address lookup or manual positioning); owner-only.',
    example: 45.4642,
  })
  @IsLatitude()
  latitude: number;

  @ApiProperty({ example: 9.19 })
  @IsLongitude()
  longitude: number;

  @ApiPropertyOptional({
    description: 'IANA timezone; defaults to the resolved city timezone.',
    example: 'Europe/Rome',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  accessibilityNotes?: string | null;

  @ApiPropertyOptional({
    enum: LANGUAGES,
    default: 'en',
    description: 'Language of the resolved city name.',
  })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: (typeof LANGUAGES)[number];
}

export class UpdateVenueRequestDto {
  @ApiProperty({ description: 'Revision the edit is based on.', minimum: 1 })
  @IsInt()
  @Min(1)
  expectedRevision: number;

  @ApiPropertyOptional({ minLength: 2, maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ enum: VENUE_CATEGORIES })
  @IsOptional()
  @IsIn(VENUE_CATEGORIES)
  category?: VenueCategory;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  address?: string;

  @ApiPropertyOptional({ description: 'Send together with longitude.' })
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional({ description: 'Send together with latitude.' })
  @IsOptional()
  @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional({ example: 'Europe/Rome' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  accessibilityNotes?: string | null;

  @ApiPropertyOptional({ enum: LANGUAGES, default: 'en' })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: (typeof LANGUAGES)[number];
}

export class VenueDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: VENUE_CATEGORIES })
  category: VenueCategory;

  @ApiProperty({ type: CityDto })
  city: CityDto;

  @ApiProperty({ example: 'Europe/Rome' })
  timezone: string;

  @ApiProperty({ type: String, nullable: true })
  accessibilityNotes: string | null;

  @ApiProperty({ description: 'Owner-only exact address.' })
  address: string;

  @ApiProperty({ description: 'Owner-only exact point.' })
  latitude: number;

  @ApiProperty({ description: 'Owner-only exact point.' })
  longitude: number;

  @ApiProperty({ minimum: 1 })
  revision: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: string;
}

export class VenueListDto {
  @ApiProperty({ type: [VenueDto], maxItems: 20 })
  venues: VenueDto[];
}
