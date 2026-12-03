import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiHeader,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { OperationDto } from '../commands/operations.dto.js';
import {
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../auth/auth.guard.js';
import { ApiErrorDto } from '../common/errors/api-error.js';
import {
  AssignmentRequestDto,
  DecideRequestDto,
  ParticipantListDto,
  ParticipationResultDto,
  RequestSeatDto,
} from './participation.dto.js';
import { ParticipationService } from './participation.service.js';
import { SessionDto } from './sessions.dto.js';

const ip = (req: Request) => req.ip ?? 'unknown';
const uuid = () => new ParseUUIDPipe();
const KEY_HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description:
    'UUIDv7 generated once per user intent; retry an ambiguous attempt with the same key',
};
const PENDING =
  'Durably accepted, outcome not committed within ten seconds. Never a confirmed seat: show In progress and read GET /v1/me/operations/:id only on explicit Check result or re-entry.';

@ApiTags('participation')
@Controller('sessions/:id')
@Authenticated()
export class ParticipationController {
  constructor(private readonly participation: ParticipationService) {}

  @Post('requests')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'requestSeat',
    summary:
      'Ask for one seat in a published game that has not started. Retrying returns the existing pending or approved membership; a pending request never reserves a seat.',
  })
  @ApiHeader(KEY_HEADER)
  @ApiOkResponse({ type: SessionDto })
  @ApiAcceptedResponse({ type: OperationDto, description: PENDING })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'TABLE_FULL, JOINING_CLOSED, SESSION_CLOSED, REQUEST_REJECTED, REQUEST_LIMIT_REACHED, MEMBERSHIP_LIMIT_REACHED, CONFLICT (stale expectedVersion or own game)',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  async request(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: RequestSeatDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionDto | OperationDto> {
    const reply = await this.participation.request(
      auth.userId,
      ip(req),
      id,
      key,
      body,
    );
    res.status(reply.status);
    return reply.body;
  }

  @Delete('participation')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'withdrawFromSession',
    summary:
      'Withdraw your own request or seat immediately, until the game ends (also after it started). Repeating it is safe; it never reopens joining.',
  })
  @ApiOkResponse({ type: SessionDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'SESSION_CLOSED, CONFLICT (the host uses hostParticipates)',
  })
  withdraw(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.participation.withdraw(auth.userId, ip(req), id);
  }

  @Get('participants')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'listParticipants',
    summary:
      'Host: pending requests and approved players. Approved players: the confirmed players only.',
  })
  @ApiOkResponse({ type: ParticipantListDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  list(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Req() req: Request,
  ): Promise<ParticipantListDto> {
    return this.participation.list(auth.userId, ip(req), id);
  }

  @Patch('requests/:requestId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'decideSeatRequest',
    summary:
      'Host approves or rejects one pending request. Capacity is rechecked under the session lock; the approved player is placed in the given slot, their preference or the first free slot.',
  })
  @ApiHeader(KEY_HEADER)
  @ApiOkResponse({ type: ParticipationResultDto })
  @ApiAcceptedResponse({ type: OperationDto, description: PENDING })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'TABLE_FULL, SLOT_UNAVAILABLE, JOINING_CLOSED, SESSION_CLOSED, CONFLICT (stale version or request no longer pending)',
  })
  async decide(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('requestId', uuid()) requestId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: DecideRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ParticipationResultDto | OperationDto> {
    const reply = await this.participation.decide(
      auth.userId,
      ip(req),
      id,
      requestId,
      key,
      body,
    );
    res.status(reply.status);
    return reply.body;
  }

  @Patch('participants/:participationId/assignment')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'assignParticipant',
    summary:
      'Host moves an approved player to a group/team/role; never adds a seat',
  })
  @ApiOkResponse({ type: ParticipationResultDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'SLOT_UNAVAILABLE, SESSION_CLOSED, CONFLICT',
  })
  assign(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('participationId', uuid()) participationId: string,
    @Body() body: AssignmentRequestDto,
    @Req() req: Request,
  ): Promise<ParticipationResultDto> {
    return this.participation.assign(
      auth.userId,
      ip(req),
      id,
      participationId,
      body,
    );
  }
}
