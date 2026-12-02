import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../auth/auth.guard.js';
import { ApiErrorDto } from '../common/errors/api-error.js';
import {
  CreateVenueRequestDto,
  LocationSearchRequestDto,
  LocationSearchResponseDto,
  UpdateVenueRequestDto,
  VenueDto,
  VenueListDto,
} from './places.dto.js';
import { PlacesService } from './places.service.js';

const ip = (req: Request) => req.ip ?? 'unknown';

@ApiTags('places')
@Controller()
@Authenticated()
export class PlacesController {
  constructor(private readonly places: PlacesService) {}

  @Post('locations/search')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'searchLocations',
    summary:
      'Host address lookup (worldwide). Not a discovery origin; input stays in the body.',
  })
  @ApiOkResponse({ type: LocationSearchResponseDto })
  @ApiTooManyRequestsResponse({
    type: ApiErrorDto,
    description: 'RATE_LIMITED',
  })
  @ApiServiceUnavailableResponse({
    type: ApiErrorDto,
    description: 'GEOCODING_UNAVAILABLE',
  })
  search(
    @CurrentAuth() auth: AuthContext,
    @Body() body: LocationSearchRequestDto,
    @Req() req: Request,
  ): Promise<LocationSearchResponseDto> {
    return this.places.search(
      auth.userId,
      ip(req),
      body.query,
      body.language ?? 'en',
    );
  }

  @Get('venues/mine')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listMyVenues',
    summary: 'Own saved venues with their exact locations (owner only)',
  })
  @ApiOkResponse({ type: VenueListDto })
  async mine(@CurrentAuth() auth: AuthContext): Promise<VenueListDto> {
    return { venues: await this.places.list(auth.userId) };
  }

  @Post('venues')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'createVenue',
    summary:
      'Save a venue; the canonical city and timezone are resolved from the point',
  })
  @ApiCreatedResponse({ type: VenueDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'VENUE_LIMIT_REACHED',
  })
  @ApiResponse({
    status: 422,
    type: ApiErrorDto,
    description: 'CITY_UNRESOLVED',
  })
  @ApiServiceUnavailableResponse({
    type: ApiErrorDto,
    description: 'GEOCODING_UNAVAILABLE',
  })
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateVenueRequestDto,
    @Req() req: Request,
  ): Promise<VenueDto> {
    return this.places.create(auth.userId, ip(req), body);
  }

  @Patch('venues/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'updateVenue',
    summary:
      'Edit an owned venue (new revision); existing session snapshots are not moved',
  })
  @ApiOkResponse({ type: VenueDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'Stale revision' })
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateVenueRequestDto,
    @Req() req: Request,
  ): Promise<VenueDto> {
    return this.places.update(auth.userId, ip(req), id, body);
  }

  @Delete('venues/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'deleteVenue',
    summary: 'Delete an owned venue and its saved location',
  })
  @ApiNoContentResponse()
  remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ): Promise<void> {
    return this.places.remove(auth.userId, ip(req), id);
  }
}
