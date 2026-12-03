import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsString, Matches, MaxLength } from 'class-validator';

export class RegisterPushDeviceDto {
  @ApiProperty({
    example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]',
    description: 'Expo push token of this installation',
  })
  @IsString()
  @MaxLength(200)
  @Matches(/^Expo(nent)?PushToken\[[^\]\s]+\]$/)
  token: string;

  @ApiProperty({ type: String, enum: ['android', 'ios'] })
  @IsIn(['android', 'ios'])
  platform: 'android' | 'ios';

  @ApiProperty({
    description:
      'Push preference: false keeps the association but sends nothing (in-app inbox only)',
  })
  @IsBoolean()
  enabled: boolean;
}

export class PushDeviceDto {
  @ApiProperty({ format: 'uuid' })
  installationId: string;

  @ApiProperty({ type: String, enum: ['android', 'ios'] })
  platform: 'android' | 'ios';

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({
    description:
      'False after the provider reported the token invalid; register again with a fresh token',
  })
  tokenValid: boolean;

  @ApiProperty({ format: 'date-time' })
  lastSeenAt: string;
}
