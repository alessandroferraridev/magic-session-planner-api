import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiErrorDto } from '../common/errors/api-error.js';
import {
  CommandOperationDto,
  CommandProbeRequestDto,
} from './command-probe.dto.js';
import { CommandProbeService } from './command-probe.service.js';

/**
 * Prototype of the durable command contract (roadmap step 1). Registered only
 * when COMMAND_PROBE_ENABLED is true, which configuration forbids in
 * production. Business commands reuse this protocol from step 3 onwards.
 */
@ApiTags('diagnostics')
@Controller('diagnostics/command-probe')
export class CommandProbeController {
  constructor(private readonly probe: CommandProbeService) {}

  @Post()
  @ApiOperation({
    operationId: 'submitCommandProbe',
    summary: 'Submit a durable prototype command (non-production only)',
    description:
      'Prepares a receipt, durably starts a Workflow run with only the operation ID, ' +
      'then waits at most ten seconds. Returns the outcome, or 202 with the operation ' +
      'state. Clients never poll; they read the outcome explicitly.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Client-generated UUIDv7, at most 24 hours old',
  })
  @ApiOkResponse({
    type: CommandOperationDto,
    description: 'Committed success',
  })
  @ApiAcceptedResponse({
    type: CommandOperationDto,
    description: 'Durably accepted, outcome pending',
  })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'IDEMPOTENCY_CONFLICT, IDEMPOTENCY_KEY_EXPIRED, PROBE_REJECTED or OPERATION_EXPIRED',
  })
  async submit(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: CommandProbeRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CommandOperationDto> {
    const result = await this.probe.submit(idempotencyKey, body);
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.kind === 'pending' ? HttpStatus.ACCEPTED : HttpStatus.OK);
    return result.operation;
  }

  @Get(':operationId')
  @ApiOperation({
    operationId: 'getCommandProbe',
    summary: 'Explicitly read a prototype command outcome',
  })
  @ApiOkResponse({ type: CommandOperationDto })
  @ApiNotFoundResponse({
    type: ApiErrorDto,
    description: 'OPERATION_NOT_FOUND',
  })
  @ApiServiceUnavailableResponse({
    type: ApiErrorDto,
    description: 'Row busy; retry explicitly',
  })
  async read(
    @Param('operationId', new ParseUUIDPipe()) operationId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CommandOperationDto> {
    res.setHeader('Cache-Control', 'no-store');
    return this.probe.read(operationId);
  }
}
