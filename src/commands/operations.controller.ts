import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../auth/auth.guard.js';
import { ApiErrorDto } from '../common/errors/api-error.js';
import { OperationDto } from './operations.dto.js';
import { UserCommandsService } from './user-commands.service.js';

@ApiTags('sync')
@Controller('me/operations')
@Authenticated()
export class OperationsController {
  constructor(private readonly commands: UserCommandsService) {}

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'getOperation',
    summary:
      'Explicitly read the outcome of one of your commands (Check result, app re-entry). Accepted work past its deadline is expired here. Never poll this route.',
  })
  @ApiOkResponse({ type: OperationDto })
  @ApiNotFoundResponse({
    type: ApiErrorDto,
    description: 'OPERATION_NOT_FOUND',
  })
  @ApiServiceUnavailableResponse({
    type: ApiErrorDto,
    description: 'The command is being updated; retry explicitly',
  })
  read(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<OperationDto> {
    return this.commands.read(auth.userId, id);
  }
}
