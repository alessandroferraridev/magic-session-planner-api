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
import { FORMAT_CATALOGUE } from '../../src/formats/catalogue/catalogue.js';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import { runRetention } from '../../src/maintenance/retention.js';
import {
  COMPLETION_SCHEDULER,
  RecordingCompletionScheduler,
} from '../../src/sessions/completion-scheduler.js';
import { completeSession } from '../../src/sessions/session-completion.js';
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import { ControlledGeocoder } from '../support/controlled-geocoder.js';
import { signIn, type TestUser } from '../support/signed-in.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const HOUR = 3_600_000;
let counter = 0;
function uuidV7(): string {
  const hex = Date.now().toString(16).padStart(12, '0');
  const tail = (++counter).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-${tail}`;
}

describe('game completion jobs', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let tx: TransactionRunner;
  let issuer: ControlledIssuer;
  let scheduler: RecordingCompletionScheduler;
  let host: TestUser;
  let alice: TestUser;
  let venueId: string;
  const http = () => request(app.getHttpServer());

  async function game(): Promise<string> {
    const created = await http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId,
        title: 'Pauper league',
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

  const state = async (id: string) =>
    (
      await pool.query<{ lifecycle: string; completion_generation: number }>(
        `SELECT lifecycle, completion_generation FROM sessions WHERE id = $1`,
        [id],
      )
    ).rows[0];
  /** Moves a game into the past (start and end), keeping its generation. */
  const endedAgo = (id: string, minutes: number) =>
    pool.query(
      `UPDATE sessions SET starts_at = now() - interval '5 hours',
              ends_at = now() - make_interval(mins => $2) WHERE id = $1`,
      [id, minutes],
    );

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    tx = pgTransactionRunner(pool);
    issuer = await ControlledIssuer.create();
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      places: { providers: [new ControlledGeocoder().provider] },
    });
    scheduler = app.get(COMPLETION_SCHEDULER);
    host = await signIn(app, issuer, { displayName: 'Host' });
    alice = await signIn(app, issuer, { displayName: 'Alice' });
    venueId = (
      await http()
        .post('/v1/venues')
        .set(host.auth)
        .send({
          name: 'Corner Game Store',
          category: 'public_space',
          address: 'Via Roma 1, 20121 Milan, Italy',
          latitude: 45.4701,
          longitude: 9.1872,
        })
        .expect(201)
    ).body.id;
  });

  beforeEach(async () => {
    scheduler.scheduled.length = 0;
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('schedules completion on publish and completes the game after its end', async () => {
    const id = await game();
    expect(scheduler.scheduled).toEqual([
      { sessionId: id, generation: 1, endsAt: expect.any(String) },
    ]);
    const target = scheduler.scheduled[0] as {
      sessionId: string;
      generation: number;
      endsAt: string;
    };
    // Before the end nothing changes.
    expect(await tx((t) => completeSession(t, target, new Date()))).toBe(
      'early',
    );
    await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(alice.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    await endedAgo(id, 1);
    // Membership changes never suppress completion.
    expect(await tx((t) => completeSession(t, target, new Date()))).toBe(
      'completed',
    );
    expect((await state(id))?.lifecycle).toBe('completed');
    // A repeated job is harmless.
    expect(await tx((t) => completeSession(t, target, new Date()))).toBe(
      'stale',
    );
    const detail = await http()
      .get(`/v1/sessions/${id}`)
      .set(host.auth)
      .expect(200);
    expect(detail.body.lifecycle).toBe('completed');
    // Completed history is terminal.
    const closed = await http()
      .post(`/v1/sessions/${id}/cancel`)
      .set(host.auth)
      .expect(409);
    expect(closed.body.code).toBe('SESSION_CLOSED');
    expect((await state(id))?.lifecycle).toBe('completed');
  });

  it('reschedules when the end moves; the old job becomes stale', async () => {
    const id = await game();
    const first = scheduler.scheduled[0] as {
      sessionId: string;
      generation: number;
      endsAt: string;
    };
    await http()
      .patch(`/v1/sessions/${id}`)
      .set(host.auth)
      .send({ expectedVersion: 2, title: 'Renamed' })
      .expect(200);
    // Unrelated edits keep the generation and schedule nothing new.
    expect(scheduler.scheduled).toHaveLength(1);
    const later = new Date(Date.now() + 60 * 3_600_000).toISOString();
    await http()
      .patch(`/v1/sessions/${id}`)
      .set(host.auth)
      .send({ expectedVersion: 3, endsAt: later })
      .expect(200);
    expect(scheduler.scheduled[1]).toEqual({
      sessionId: id,
      generation: 2,
      endsAt: later,
    });
    await endedAgo(id, 1);
    expect(await tx((t) => completeSession(t, first, new Date()))).toBe(
      'stale',
    );
    expect((await state(id))?.lifecycle).toBe('published');
    expect(
      await tx((t) =>
        completeSession(t, scheduler.scheduled[1] as typeof first, new Date()),
      ),
    ).toBe('completed');
  });

  it('leaves cancelled games alone and completes overdue ones daily', async () => {
    const cancelled = await game();
    await http()
      .post(`/v1/sessions/${cancelled}/cancel`)
      .set(host.auth)
      .expect(200);
    const cancelledTarget = scheduler.scheduled[0] as {
      sessionId: string;
      generation: number;
      endsAt: string;
    };
    await endedAgo(cancelled, 1);
    expect(
      await tx((t) => completeSession(t, cancelledTarget, new Date())),
    ).toBe('stale');
    expect((await state(cancelled))?.lifecycle).toBe('cancelled');
    // A deleted game is simply stale.
    expect(
      await tx((t) =>
        completeSession(
          t,
          {
            ...cancelledTarget,
            sessionId: '00000000-0000-4000-8000-000000000000',
          },
          new Date(),
        ),
      ),
    ).toBe('stale');

    const lost = await game();
    const recent = await game();
    await endedAgo(lost, 90);
    await endedAgo(recent, 10);
    const result = await tx((t) => runRetention(t, new Date()));
    expect(result.completedSessions).toBe(1);
    expect((await state(lost))?.lifecycle).toBe('completed');
    expect((await state(recent))?.lifecycle).toBe('published');
  });
});
