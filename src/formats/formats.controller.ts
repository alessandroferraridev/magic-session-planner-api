import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../auth/auth.guard.js';
import { ApiErrorDto } from '../common/errors/api-error.js';
import {
  FormatCatalogueDto,
  FormatQueryDto,
  FormatRevisionDto,
  FormatSuggestionDto,
  FormatSuggestionRequestDto,
} from './formats.dto.js';
import { FormatsService } from './formats.service.js';

@ApiTags('formats')
@Controller()
@Authenticated()
export class FormatsController {
  constructor(private readonly formats: FormatsService) {}

  @Get('formats')
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({
    operationId: 'listFormats',
    summary:
      'Versioned format catalogue; optional name/alias search and family, medium and lifecycle filters. ETag per revision.',
  })
  @ApiOkResponse({ type: FormatCatalogueDto })
  @ApiResponse({ status: 304, description: 'Catalogue revision unchanged' })
  list(
    @Query() query: FormatQueryDto,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): FormatCatalogueDto | undefined {
    res.setHeader('ETag', this.formats.etag);
    const unfiltered = Object.values(query).every((v) => v === undefined);
    if (unfiltered && ifNoneMatch === this.formats.etag) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return this.formats.list(query);
  }

  @Get('formats/:code/revisions/:revision')
  @Header('Cache-Control', 'private, max-age=86400')
  @ApiOperation({
    operationId: 'getFormatRevision',
    summary: 'Immutable rules/profile metadata and host fields of one revision',
  })
  @ApiOkResponse({ type: FormatRevisionDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  revision(
    @Param('code') code: string,
    @Param('revision') revision: string,
  ): FormatRevisionDto {
    return this.formats.revision(code, revision);
  }

  @Post('format-suggestions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'suggestFormat',
    summary:
      'Private catalogue suggestion for operator review (2/day; at most 5 open)',
  })
  @ApiCreatedResponse({ type: FormatSuggestionDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'SUGGESTION_LIMIT_REACHED',
  })
  suggest(
    @CurrentAuth() auth: AuthContext,
    @Body() body: FormatSuggestionRequestDto,
    @Req() req: Request,
  ): Promise<FormatSuggestionDto> {
    return this.formats.suggest(auth.userId, req.ip ?? 'unknown', body);
  }
}
