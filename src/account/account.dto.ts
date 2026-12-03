import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { IdentityChangeRequestDto } from '../auth/auth.dto.js';

export class DeleteAccountRequestDto extends IdentityChangeRequestDto {
  @ApiProperty({
    type: String,
    enum: ['google', 'apple'],
    description:
      'Linked provider proved in this request (the one the deletion transaction was started for)',
  })
  @IsIn(['google', 'apple'])
  provider: 'google' | 'apple';
}

export class DeletionResultDto {
  @ApiProperty({ format: 'uuid', description: 'Deletion ledger reference' })
  requestId: string;

  @ApiProperty({
    description:
      'Access, hosted games and memberships already ended; personal data is purged within 30 days',
  })
  status: 'deleted';
}
