import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiNoContentResponse,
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
import { PushDeviceDto, RegisterPushDeviceDto } from './push-devices.dto.js';
import { PushDevicesService } from './push-devices.service.js';

const ip = (req: Request) => req.ip ?? 'unknown';

@ApiTags('sync')
@Controller('me/push-devices')
@Authenticated()
export class PushDevicesController {
  constructor(private readonly devices: PushDevicesService) {}

  @Put(':installationId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'registerPushDevice',
    summary:
      'Registers or updates the push token and preference of the installation you are signed in on. Call on sign-in and on foreground return (renews the 90-day association); denial of OS permission simply means not registering or enabled=false.',
  })
  @ApiOkResponse({ type: PushDeviceDto })
  @ApiForbiddenResponse({
    type: ApiErrorDto,
    description: 'INSTALLATION_MISMATCH: not the signed-in installation',
  })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  register(
    @CurrentAuth() auth: AuthContext,
    @Param('installationId', new ParseUUIDPipe()) installationId: string,
    @Body() body: RegisterPushDeviceDto,
    @Req() req: Request,
  ): Promise<PushDeviceDto> {
    return this.devices.register(
      auth.userId,
      auth.sessionId,
      ip(req),
      installationId,
      body,
    );
  }

  @Delete(':installationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'removePushDevice',
    summary:
      'Removes this installation’s push association (idempotent). Logout and session revocation also remove it.',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto })
  remove(
    @CurrentAuth() auth: AuthContext,
    @Param('installationId', new ParseUUIDPipe()) installationId: string,
    @Req() req: Request,
  ): Promise<void> {
    return this.devices.remove(
      auth.userId,
      auth.sessionId,
      ip(req),
      installationId,
    );
  }
}
