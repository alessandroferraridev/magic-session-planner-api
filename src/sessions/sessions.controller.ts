import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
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
  CancelSessionRequestDto,
  CreateSessionRequestDto,
  MySessionsQueryDto,
  SessionDto,
  SessionListDto,
  SessionLocationDto,
  SessionVersionRequestDto,
  UpdateSessionRequestDto,
} from './sessions.dto.js';
import { SessionsService } from './sessions.service.js';

const ip = (req: Request) => req.ip ?? 'unknown';

@ApiTags('sessions')
@Controller()
@Authenticated()
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Post('sessions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'createSession',
    summary:
      'Create a draft at one of your venues; hostParticipates (default true) takes a seat in the same transaction. Retrying the same Idempotency-Key and body returns the same session.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv7 generated once per creation attempt',
  })
  @ApiCreatedResponse({ type: SessionDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'DRAFT_LIMIT_REACHED, MEMBERSHIP_LIMIT_REACHED, FORMAT_PROFILE_CHANGED, IDEMPOTENCY_CONFLICT',
  })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description: 'CONTENT_NOT_ALLOWED, UNSUPPORTED_FORMAT_SCHEMA',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  create(
    @CurrentAuth() auth: AuthContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateSessionRequestDto,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.sessions.create(auth.userId, ip(req), key, body);
  }

  @Get('sessions/:id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'getSession',
    summary:
      'City-level detail. Drafts only for the host; ended/cancelled history only for the host and own participants. Never the address.',
  })
  @ApiOkResponse({ type: SessionDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  get(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.sessions.detail(auth.userId, ip(req), id);
  }

  @Patch('sessions/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'updateSession',
    summary:
      'Host edits any business field, including hostParticipates, with expectedVersion; the result must fit capacity',
  })
  @ApiOkResponse({ type: SessionDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'CONFLICT (stale version or capacity below confirmed), TABLE_FULL, SESSION_CLOSED, FORMAT_PROFILE_CHANGED',
  })
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateSessionRequestDto,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.sessions.update(auth.userId, ip(req), id, body);
  }

  @Post('sessions/:id/publish')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'publishSession',
    summary: 'Validate and publish a draft (at most 5 published games)',
  })
  @ApiOkResponse({ type: SessionDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'PUBLISHED_LIMIT_REACHED, CONFLICT, SESSION_CLOSED',
  })
  publish(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SessionVersionRequestDto,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.sessions.publish(
      auth.userId,
      ip(req),
      id,
      body.expectedVersion,
    );
  }

  @Post('sessions/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'cancelSession',
    summary:
      'Host cancels a draft or active game immediately; retries return the cancelled state',
  })
  @ApiOkResponse({ type: SessionDto })
  cancel(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() _body: CancelSessionRequestDto,
    @Req() req: Request,
  ): Promise<SessionDto> {
    return this.sessions.cancel(auth.userId, ip(req), id);
  }

  @Get('sessions/:id/location')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'getSessionLocation',
    summary:
      'Exact address for the host or approved players of a game that has not ended',
  })
  @ApiOkResponse({ type: SessionLocationDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  location(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ): Promise<SessionLocationDto> {
    return this.sessions.location(auth.userId, ip(req), id);
  }

  @Get('me/sessions')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'listMySessions',
    summary:
      'Hosted, requested or confirmed sessions; status=history includes cancelled and ended games',
  })
  @ApiOkResponse({ type: SessionListDto })
  mine(
    @CurrentAuth() auth: AuthContext,
    @Query() query: MySessionsQueryDto,
    @Req() req: Request,
  ): Promise<SessionListDto> {
    return this.sessions.mine(auth.userId, ip(req), query);
  }
}
