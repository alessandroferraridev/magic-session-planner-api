import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../auth/auth.guard.js';
import { ApiErrorDto } from '../common/errors/api-error.js';
import {
  DiscoverySearchRequestDto,
  DiscoverySearchResponseDto,
} from './discovery.dto.js';
import { DiscoveryService } from './discovery.service.js';

@ApiTags('discovery')
@Controller()
@Authenticated()
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Post('discovery/search')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'searchDiscovery',
    summary:
      'Published games in the city of the current position and in cities within the radius. Position only in the body; results are city-only, without venue, address, coordinates or distance.',
  })
  @ApiOkResponse({ type: DiscoverySearchResponseDto })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description: 'CITY_UNRESOLVED: no city for this position; retry later',
  })
  @ApiServiceUnavailableResponse({
    type: ApiErrorDto,
    description: 'GEOCODING_UNAVAILABLE',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  search(
    @CurrentAuth() auth: AuthContext,
    @Body() body: DiscoverySearchRequestDto,
    @Req() req: Request,
  ): Promise<DiscoverySearchResponseDto> {
    return this.discovery.search(auth.userId, req.ip ?? 'unknown', body);
  }
}
