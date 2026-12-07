import { ApiProperty } from '@nestjs/swagger';
import { SIGN_IN_FLOWS, type SignInFlow } from './identity-providers.js';

export class SignInFlowsDto {
  @ApiProperty({ type: String, enum: SIGN_IN_FLOWS })
  android: SignInFlow;

  @ApiProperty({ type: String, enum: SIGN_IN_FLOWS })
  ios: SignInFlow;

  @ApiProperty({
    type: String,
    enum: SIGN_IN_FLOWS,
    description: 'Web app flow; `unavailable` hides the provider on web',
  })
  web: SignInFlow;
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
