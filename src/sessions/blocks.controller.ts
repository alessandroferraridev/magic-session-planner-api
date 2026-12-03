import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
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
import { BlockDto, BlockPageDto, BlockQueryDto } from './blocks.dto.js';
import { BlocksService } from './blocks.service.js';

const ip = (req: Request) => req.ip ?? 'unknown';
const uuid = () => new ParseUUIDPipe();

@ApiTags('safety')
@Controller('me/blocks')
@Authenticated()
export class BlocksController {
  constructor(private readonly blocks: BlocksService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'listBlocks',
    summary: 'Your own block list, newest first (cursor pages of up to 50)',
  })
  @ApiOkResponse({ type: BlockPageDto })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: BlockQueryDto,
    @Req() req: Request,
  ): Promise<BlockPageDto> {
    return this.blocks.page(auth.userId, ip(req), query);
  }

  @Put(':userId')
  @ApiOperation({
    operationId: 'blockUser',
    summary:
      'Blocks a user you have seen (shared game or public host) and applies the safety effects immediately: in shared active games the blocked user leaves yours, and you leave theirs or games where you are both players. Idempotent; 10/min per user.',
  })
  @ApiOkResponse({ type: BlockDto })
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description: 'Blocking yourself',
  })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'BLOCK_LIMIT_REACHED',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  block(
    @CurrentAuth() auth: AuthContext,
    @Param('userId', uuid()) userId: string,
    @Req() req: Request,
  ): Promise<BlockDto> {
    return this.blocks.block(auth.userId, ip(req), userId);
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'unblockUser',
    summary:
      'Removes your own block (idempotent). Memberships and location access are not restored.',
  })
  @ApiNoContentResponse()
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  unblock(
    @CurrentAuth() auth: AuthContext,
    @Param('userId', uuid()) userId: string,
    @Req() req: Request,
  ): Promise<void> {
    return this.blocks.unblock(auth.userId, ip(req), userId);
  }
}
