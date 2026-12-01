import { Controller, Get, Header, HttpStatus, Res } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { LivenessDto, ReadinessDto } from './health.dto.js';
import { HealthService } from './health.service.js';

/**
 * Deployed source revision (public repository commit), so CI can tell when a
 * deployment of a given commit is live. 'local' outside Vercel.
 */
export const REVISION_HEADER = 'X-Api-Revision';
export function deployedRevision(env: NodeJS.ProcessEnv = process.env): string {
  return env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || 'local';
}

const revisionHeader = {
  [REVISION_HEADER]: {
    description:
      'Deployed source revision (12-character commit SHA or "local")',
    schema: { type: 'string' },
  },
};

/** Public minimal service status. Served outside the /v1 prefix. */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get('live')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getLiveness',
    summary: 'Process liveness; does not touch dependencies',
  })
  @ApiOkResponse({ type: LivenessDto, headers: revisionHeader })
  live(@Res({ passthrough: true }) res: Response): LivenessDto {
    res.setHeader(REVISION_HEADER, deployedRevision());
    return { status: 'ok' };
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getReadiness',
    summary: 'Readiness: database, PostGIS and schema migrations',
  })
  @ApiOkResponse({ type: ReadinessDto, headers: revisionHeader })
  @ApiServiceUnavailableResponse({
    type: ReadinessDto,
    headers: revisionHeader,
  })
  async ready(
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReadinessDto> {
    res.setHeader(REVISION_HEADER, deployedRevision());
    const result = await this.health.readiness();
    if (result.status !== 'ok') res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return result;
  }
}
