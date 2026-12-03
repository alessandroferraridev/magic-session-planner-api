import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Body, Controller, HttpCode, Module, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { IsInt, IsString, Max, Min } from 'class-validator';
import request from 'supertest';
import { startTestApp } from '../support/test-app.js';
import { testConfig } from '../support/test-database.js';

class ProbeDto {
  @IsString()
  title: string;

  @IsInt()
  @Min(1)
  @Max(100)
  radiusKm: number;
}

/** Test-only route proving the global HTTP pipeline on a /v1 business path. */
@Controller('validation-probe')
class ProbeController {
  @Post()
  @HttpCode(200)
  echo(@Body() body: ProbeDto): { received: ProbeDto; isDto: boolean } {
    return { received: body, isDto: body instanceof ProbeDto };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

describe('global request validation over HTTP', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startTestApp(
      testConfig('postgres://nobody:nothing@127.0.0.1:1/missing'),
      { imports: [ProbeModule] },
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it('serves business routes under /v1 and transforms valid DTOs', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/validation-probe')
      .send({ title: 'Cube night', radiusKm: 10 })
      .expect(200);
    expect(res.body).toEqual({
      received: { title: 'Cube night', radiusKm: 10 },
      isDto: true,
    });
  });

  it('rejects unknown fields and invalid values with field errors', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/validation-probe')
      .send({ title: 'Cube night', radiusKm: 500, hostId: 'someone-else' })
      .expect(400);
    expect(res.body).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Request validation failed',
      fieldErrors: expect.arrayContaining([
        { field: 'radiusKm', constraints: ['max'] },
        { field: 'hostId', constraints: ['whitelistValidation'] },
      ]),
      requestId: res.headers['x-request-id'],
    });
  });
});
