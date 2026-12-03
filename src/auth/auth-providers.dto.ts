import { ApiProperty } from '@nestjs/swagger';

export class SignInFlowsDto {
  @ApiProperty({ type: String, enum: ['native', 'browser'] })
  android: 'native' | 'browser';

  @ApiProperty({ type: String, enum: ['native', 'browser'] })
  ios: 'native' | 'browser';
}

export class AuthProviderDto {
  @ApiProperty({ type: String, enum: ['google', 'apple'], example: 'google' })
  id: 'google' | 'apple';

  @ApiProperty({ type: SignInFlowsDto })
  flows: SignInFlowsDto;
}

export class AuthProvidersDto {
  @ApiProperty({
    type: [AuthProviderDto],
    description:
      'Sign-in providers enabled in this deployment, in display order',
  })
  providers: AuthProviderDto[];
}
