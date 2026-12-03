import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
} from '@nestjs/common';
import {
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
  InboxPageDto,
  InboxQueryDto,
  MarkReadDto,
  ReadResultDto,
  SnapshotDto,
} from './notifications.dto.js';
import { NotificationsService } from './notifications.service.js';

const ip = (req: Request) => req.ip ?? 'unknown';

@ApiTags('sync')
@Controller('me')
@Authenticated()
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('snapshot')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'getSnapshot',
    summary:
      'One consistent entry/re-entry snapshot: watermark, active hosted/requested/confirmed games and the newest inbox page. Call once per launch, login or foreground return, or on explicit refresh; never on a timer or per push.',
  })
  @ApiOkResponse({ type: SnapshotDto })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  snapshot(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
  ): Promise<SnapshotDto> {
    return this.notifications.snapshot(auth.userId, ip(req));
  }

  @Get('notifications')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'listNotifications',
    summary:
      'Older inbox pages on explicit scroll (cursor pagination); not a polling endpoint',
  })
  @ApiOkResponse({ type: InboxPageDto })
  list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: InboxQueryDto,
    @Req() req: Request,
  ): Promise<InboxPageDto> {
    return this.notifications.list(auth.userId, ip(req), query);
  }

  @Patch('notifications/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'markNotificationRead',
    summary:
      'Synchronous read acknowledgement: updates this entry and the recipient revision, never creates a new notification',
  })
  @ApiOkResponse({ type: ReadResultDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  markRead(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() _body: MarkReadDto,
    @Req() req: Request,
  ): Promise<ReadResultDto> {
    return this.notifications.markRead(auth.userId, ip(req), id);
  }
}
