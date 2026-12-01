import { describe, expect, it } from '@jest/globals';
import { Type } from 'class-transformer';
import { IsInt, IsString, Max, Min, ValidateNested } from 'class-validator';
import { ApiException } from '../errors/api-error.js';
import { createValidationPipe } from './validation.js';

class AreaDto {
  @IsInt()
  @Min(1)
  @Max(100)
  radiusKm: number;
}

class SearchDto {
  @IsString()
  title: string;

  @ValidateNested()
  @Type(() => AreaDto)
  area: AreaDto;
}

const pipe = createValidationPipe();
const meta = { type: 'body' as const, metatype: SearchDto };

async function rejectionOf(value: unknown): Promise<ApiException> {
  try {
    await pipe.transform(value, meta);
  } catch (error) {
    return error as ApiException;
  }
  throw new Error('expected validation failure');
}

describe('global validation pipe', () => {
  it('returns a DTO instance for valid input', async () => {
    const result = await pipe.transform(
      { title: 'Commander night', area: { radiusKm: 10 } },
      meta,
    );
    expect(result).toBeInstanceOf(SearchDto);
  });

  it('rejects unknown properties', async () => {
    const error = await rejectionOf({
      title: 'x',
      area: { radiusKm: 10 },
      ownerId: 'someone-else',
    });
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.fieldErrors).toEqual([
      { field: 'ownerId', constraints: ['whitelistValidation'] },
    ]);
  });

  it('reports nested field paths with constraint names but no values', async () => {
    const error = await rejectionOf({ title: 42, area: { radiusKm: 500 } });
    expect(error.getStatus()).toBe(400);
    expect(error.fieldErrors).toEqual([
      { field: 'title', constraints: ['isString'] },
      { field: 'area.radiusKm', constraints: ['max'] },
    ]);
    expect(JSON.stringify(error.getResponse())).not.toContain('500');
  });
});
