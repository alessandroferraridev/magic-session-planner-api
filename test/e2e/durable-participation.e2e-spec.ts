import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import request from 'supertest';
import {
  COMMAND_CLOCK,
  COMMAND_STARTER,
  COMMAND_WAIT_MS,
} from '../../src/commands/command-starter.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import { FORMAT_CATALOGUE } from '../../src/formats/catalogue/catalogue.js';
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import { ControlledGeocoder } from '../support/controlled-geocoder.js';
import { GatedCommandStarter } from '../support/gated-command-starter.js';
import { signIn, type TestUser } from '../support/signed-in.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const HOUR = 3_600_000;
let counter = 0;
function uuidV7(offsetMs = 0): string {
  const hex = (Date.now() + offsetMs).toString(16).padStart(12, '0');
  const tail = (++counter).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-${tail}`;
}

const VENUE = {
  name: 'Corner Game Store',
  category: 'public_space',
  address: 'Via Roma 1, 20121 Milan, Italy',
  latitude: 45.4701,
  longitude: 9.1872,
};

describe('durable participation commands: 202, outcomes, superseding and expiry', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let starter: GatedCommandStarter;
  let host: TestUser;
  let alice: TestUser;
  let venueId: string;
  let clockOffset = 0;
  const http = () => request(app.getHttpServer());

  async function game(): Promise<string> {
    const created = await http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId,
        title: 'Commander night',
        playLanguage: 'it',
        startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + 52 * HOUR).toISOString(),
        capacity: 4,
        formatSelection: {
          formatCode: 'commander',
          formatRevision: FORMAT_CATALOGUE.revision,
          profileCode: 'commander-multiplayer',
          schemaVersion: 1,
          medium: 'paper',
          playIntent: 'casual',
          gamePlan: {
            mode: 'single-game',
            structure: 'free-for-all',
            playersPerGame: 4,
          },
          settings: {
            commander: {
              bracketRevision: FORMAT_CATALOGUE.revision,
              targetBracket: 2,
            },
          },
          logistics: { deckSupply: 'bring-own', proxyPolicy: 'by-agreement' },
        },
      })
      .expect(201);
    await http()
      .post(`/v1/sessions/${created.body.id}/publish`)
      .set(host.auth)
      .send({ expectedVersion: 1 })
      .expect(200);
    return created.body.id as string;
  }

  const ask = (id: string, key: string, body: object = {}) =>
    http()
      .post(`/v1/sessions/${id}/requests`)
      .set(alice.auth)
      .set('Idempotency-Key', key)
      .send({ expectedVersion: 2, ...body });
  const operation = (user: TestUser, id: string) =>
    http().get(`/v1/me/operations/${id}`).set(user.auth);
  const members = async (id: string) =>
    (
      await pool.query<{ status: string }>(
        `SELECT status FROM participations WHERE session_id = $1 AND NOT is_host`,
        [id],
      )
    ).rows.map((r) => r.status);

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 4 });
    starter = new GatedCommandStarter(pgTransactionRunner(pool));
    issuer = await ControlledIssuer.create();
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      places: { providers: [new ControlledGeocoder().provider] },
      commands: {
        providers: [
          { provide: COMMAND_STARTER, useValue: starter },
          { provide: COMMAND_WAIT_MS, useValue: 50 },
          {
            provide: COMMAND_CLOCK,
            useValue: () => new Date(Date.now() + clockOffset),
          },
        ],
      },
    });
    host = await signIn(app, issuer, { displayName: 'Host' });
    alice = await signIn(app, issuer, { displayName: 'Alice' });
    venueId = (
      await http().post('/v1/venues').set(host.auth).send(VENUE).expect(201)
    ).body.id;
  });

  beforeEach(async () => {
    starter.release();
    await starter.settleAll();
    clockOffset = 0;
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
    await pool.query('DELETE FROM command_operations');
  });

  afterAll(async () => {
    starter?.release();
    await starter?.settleAll();
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('answers 202 while queued, never shows a seat before success and replays the same key', async () => {
    const id = await game();
    starter.hold();
    const key = uuidV7();
    const accepted = await ask(id, key).expect(202);
    expect(accepted.body).toMatchObject({
      action: 'session.request',
      targetId: id,
      status: 'queued',
      result: null,
      syncRevision: null,
    });
    expect(Date.parse(accepted.body.executionDeadlineAt)).toBeGreaterThan(
      Date.now() + 100_000,
    );
    expect(await members(id)).toEqual([]);
    const pending = await operation(alice, accepted.body.operationId).expect(
      200,
    );
    expect(pending.body.status).toBe('queued');
    const snapshot = await http()
      .get('/v1/me/snapshot')
      .set(alice.auth)
      .expect(200);
    expect(snapshot.body.operations).toMatchObject([
      { operationId: accepted.body.operationId, status: 'queued' },
    ]);
    // Someone else cannot read it.
    await operation(host, accepted.body.operationId).expect(404);

    starter.release();
    await starter.settleAll();
    const done = await operation(alice, accepted.body.operationId).expect(200);
    expect(done.body).toMatchObject({
      status: 'succeeded',
      errorCode: null,
      result: { sessionId: id },
      syncRevision: 1,
    });
    expect(await members(id)).toEqual(['pending']);
    // Same key, same body: the stored outcome, no second effect.
    const replay = await ask(id, key).expect(200);
    expect(replay.body.ownParticipation.status).toBe('pending');
    const conflict = await ask(id, key, { preferredGroupIndex: 1 }).expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('stores domain rejections as outcomes and replays them', async () => {
    const id = await game();
    const key = uuidV7();
    const own = await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(host.auth)
      .set('Idempotency-Key', key)
      .send({ expectedVersion: 2 })
      .expect(409);
    expect(own.body.fieldErrors).toEqual([
      { field: 'session', constraints: ['isHost'] },
    ]);
    const again = await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(host.auth)
      .set('Idempotency-Key', key)
      .send({ expectedVersion: 2 })
      .expect(409);
    expect(again.body).toMatchObject({
      code: 'CONFLICT',
      fieldErrors: [{ field: 'session', constraints: ['isHost'] }],
    });
    const { rows } = await pool.query<{ status: string; error_code: string }>(
      `SELECT status, error_code FROM command_operations WHERE idempotency_key = $1`,
      [key],
    );
    expect(rows).toEqual([{ status: 'rejected', error_code: 'CONFLICT' }]);
  });

  it('refuses missing, stale and future keys without storing a receipt', async () => {
    const id = await game();
    await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(alice.auth)
      .send({ expectedVersion: 2 })
      .expect(400);
    expect((await ask(id, uuidV7(-25 * HOUR)).expect(409)).body.code).toBe(
      'IDEMPOTENCY_KEY_EXPIRED',
    );
    expect((await ask(id, uuidV7(10 * 60_000)).expect(400)).body.code).toBe(
      'INVALID_IDEMPOTENCY_KEY',
    );
    const { rows } = await pool.query(`SELECT 1 FROM command_operations`);
    expect(rows).toHaveLength(0);
  });

  it('supersedes a queued request when the player withdraws first', async () => {
    const id = await game();
    starter.hold();
    const accepted = await ask(id, uuidV7()).expect(202);
    // No membership exists yet: withdrawing still cancels the queued request.
    await http()
      .delete(`/v1/sessions/${id}/participation`)
      .set(alice.auth)
      .expect(200);
    starter.release();
    await starter.settleAll();
    const outcome = await operation(alice, accepted.body.operationId).expect(
      200,
    );
    expect(outcome.body).toMatchObject({
      status: 'rejected',
      errorCode: 'OPERATION_SUPERSEDED',
    });
    expect(await members(id)).toEqual([]);
  });

  it('caps unfinished commands at three per user', async () => {
    const ids = [await game(), await game(), await game(), await game()];
    starter.hold();
    for (const id of ids.slice(0, 3)) await ask(id, uuidV7()).expect(202);
    const fourth = await ask(ids[3] as string, uuidV7()).expect(409);
    expect(fourth.body.code).toBe('COMMAND_LIMIT_REACHED');
  });

  it('expires accepted work on an explicit read after the deadline; a late run changes nothing', async () => {
    const id = await game();
    starter.hold();
    const key = uuidV7();
    const accepted = await ask(id, key).expect(202);
    clockOffset = 3 * 60_000;
    const expired = await operation(alice, accepted.body.operationId).expect(
      200,
    );
    expect(expired.body).toMatchObject({
      status: 'expired',
      errorCode: 'OPERATION_EXPIRED',
    });
    starter.release();
    await starter.settleAll();
    expect(await members(id)).toEqual([]);
    const after = await operation(alice, accepted.body.operationId).expect(200);
    expect(after.body.status).toBe('expired');
    // Retrying the same key replays the expiry; new intent needs a new key.
    expect((await ask(id, key).expect(409)).body.code).toBe(
      'OPERATION_EXPIRED',
    );
    // Beyond the seven-day replay window the old key is refused outright.
    await pool.query(
      `UPDATE command_operations SET completed_at = now() - interval '8 days'`,
    );
    expect((await ask(id, key).expect(409)).body.code).toBe(
      'IDEMPOTENCY_KEY_EXPIRED',
    );
    await operation(alice, '00000000-0000-4000-8000-000000000000').expect(404);
  });
  it('runs host decisions as durable commands too', async () => {
    const id = await game();
    await ask(id, uuidV7()).expect(200);
    const requestId = (
      await http().get(`/v1/sessions/${id}/participants`).set(host.auth)
    ).body.participants[0].id as string;
    const decide = (sessionId: string, key = uuidV7()) =>
      http()
        .patch(`/v1/sessions/${sessionId}/requests/${requestId}`)
        .set(host.auth)
        .set('Idempotency-Key', key)
        .send({ decision: 'approve', expectedVersion: 2 });
    starter.hold();
    const accepted = await decide(id).expect(202);
    expect(accepted.body).toMatchObject({
      action: 'session.decide',
      status: 'queued',
    });
    expect(await members(id)).toEqual(['pending']);
    starter.release();
    await starter.settleAll();
    expect(await members(id)).toEqual(['approved']);
    expect(
      (await operation(host, accepted.body.operationId).expect(200)).body,
    ).toMatchObject({
      status: 'succeeded',
      result: { sessionId: id, participationId: requestId },
    });
    // Unknown games stay hidden.
    expect(
      (await decide('00000000-0000-4000-8000-000000000000').expect(404)).body
        .code,
    ).toBe('NOT_FOUND');
  });
});
