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
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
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
  AdjustGameRequestDto,
  CreateGameRequestDto,
  GameDto,
  GuestRequestDto,
  ScoreboardDto,
  SessionGuestDto,
  UpdateGameRequestDto,
} from './scoreboard.dto.js';
import { ScoreboardService } from './scoreboard.service.js';

const ip = (req: Request) => req.ip ?? 'unknown';
const uuid = () => new ParseUUIDPipe();

@ApiTags('scoreboard')
@Controller()
@Authenticated()
export class ScoreboardController {
  constructor(private readonly scoreboard: ScoreboardService) {}

  @Get('sessions/:id/games')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'getScoreboard',
    summary:
      'Games with sides and counters, guests, eligible players, suggested defaults and the summary. Host and approved participants only (others 404)',
  })
  @ApiOkResponse({ type: ScoreboardDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  list(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Req() req: Request,
  ): Promise<ScoreboardDto> {
    return this.scoreboard.scoreboard(auth.userId, ip(req), id);
  }

  @Post('sessions/:id/games')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'createGame',
    summary:
      'Start a game with its sides and members. Retrying the same Idempotency-Key and body returns the same game',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv7 generated once per creation attempt',
  })
  @ApiCreatedResponse({ type: GameDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'SCOREBOARD_CLOSED, GAME_LIMIT_REACHED, DUPLICATE_MEMBER, IDEMPOTENCY_CONFLICT',
  })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description: 'MEMBER_NOT_ELIGIBLE, CONTENT_NOT_ALLOWED',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  create(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateGameRequestDto,
    @Req() req: Request,
  ): Promise<GameDto> {
    return this.scoreboard.createGame(auth.userId, ip(req), id, key, body);
  }

  @Get('sessions/:id/games/:gameId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ operationId: 'getGame', summary: 'One game, for refresh' })
  @ApiOkResponse({ type: GameDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  get(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('gameId', uuid()) gameId: string,
    @Req() req: Request,
  ): Promise<GameDto> {
    return this.scoreboard.game(auth.userId, ip(req), id, gameId);
  }

  @Post('sessions/:id/games/:gameId/adjustments')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'adjustGame',
    summary:
      'Apply a batch of life, poison and commander-damage deltas once per operationId; returns the game',
  })
  @ApiOkResponse({ type: GameDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'SCOREBOARD_CLOSED, GAME_FINISHED',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  adjust(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('gameId', uuid()) gameId: string,
    @Body() body: AdjustGameRequestDto,
  ): Promise<GameDto> {
    return this.scoreboard.adjust(auth.userId, id, gameId, body);
  }

  @Patch('sessions/:id/games/:gameId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'updateGame',
    summary:
      'With expectedVersion: finish (winner or placements), draw, reopen, void, or change starting life before any adjustment',
  })
  @ApiOkResponse({ type: GameDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'CONFLICT (stale version), SCOREBOARD_CLOSED, GAME_FINISHED',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('gameId', uuid()) gameId: string,
    @Body() body: UpdateGameRequestDto,
    @Req() req: Request,
  ): Promise<GameDto> {
    return this.scoreboard.updateGame(auth.userId, ip(req), id, gameId, body);
  }

  @Post('sessions/:id/guests')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'addGuest',
    summary: 'Add a named guest (scoreboard label only, no access)',
  })
  @ApiCreatedResponse({ type: SessionGuestDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'SCOREBOARD_CLOSED, GUEST_LIMIT_REACHED',
  })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto })
  addGuest(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Body() body: GuestRequestDto,
    @Req() req: Request,
  ): Promise<SessionGuestDto> {
    return this.scoreboard.addGuest(auth.userId, ip(req), id, body);
  }

  @Patch('sessions/:id/guests/:guestId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'renameGuest', summary: 'Rename a guest' })
  @ApiOkResponse({ type: SessionGuestDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SCOREBOARD_CLOSED' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto })
  renameGuest(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('guestId', uuid()) guestId: string,
    @Body() body: GuestRequestDto,
    @Req() req: Request,
  ): Promise<SessionGuestDto> {
    return this.scoreboard.renameGuest(auth.userId, ip(req), id, guestId, body);
  }

  @Delete('sessions/:id/guests/:guestId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'deleteGuest',
    summary: 'Delete a guest who has not played a game',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'SCOREBOARD_CLOSED, GUEST_IN_USE',
  })
  deleteGuest(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid()) id: string,
    @Param('guestId', uuid()) guestId: string,
    @Req() req: Request,
  ): Promise<void> {
    return this.scoreboard.deleteGuest(auth.userId, ip(req), id, guestId);
  }
}
