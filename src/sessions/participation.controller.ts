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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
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
  @ApiOkResponse({ type: SessionDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'TABLE_FULL, JOINING_CLOSED, SESSION_CLOSED, REQUEST_REJECTED, REQUEST_LIMIT_REACHED, MEMBERSHIP_LIMIT_REACHED, CONFLICT (stale expectedVersion or own game)',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  request(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Body() body: RequestSeatDto,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.participation.request(auth.userId, ip(req), id, body);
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
  @ApiOkResponse({ type: ParticipationResultDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'TABLE_FULL, SLOT_UNAVAILABLE, JOINING_CLOSED, SESSION_CLOSED, CONFLICT (stale version or request no longer pending)',
  })
  decide(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('requestId', uuid()) requestId: string,
    @Body() body: DecideRequestDto,
    @Req() req: Request,
  ): Promise<ParticipationResultDto> {
    return this.participation.decide(auth.userId, ip(req), id, requestId, body);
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
