import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { FORMAT_CATALOGUE } from '../../src/formats/catalogue/catalogue.js';
import {
  InProcessPushDispatcher,
  PUSH_DISPATCHER,
  PUSH_TRANSPORT,
  RecordingPushTransport,
} from '../../src/push/push-dispatcher.js';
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

describe('push devices and delivery', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let transport: RecordingPushTransport;
  let dispatcher: InProcessPushDispatcher;
  let host: TestUser;
  let alice: TestUser;
  let venueId: string;
  const http = () => request(app.getHttpServer());
  const token = (name: string) => `ExponentPushToken[${name}]`;

  const register = (user: TestUser, body: object, installation?: string) =>
    http()
      .put(`/v1/me/push-devices/${installation ?? user.installationId}`)
      .set(user.auth)
      .send({ platform: 'android', enabled: true, ...body });
  const sentTo = (name: string) =>
    transport.sent.filter((m) => m.to === token(name));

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

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    issuer = await ControlledIssuer.create();
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      places: { providers: [new ControlledGeocoder().provider] },
    });
    transport = app.get(PUSH_TRANSPORT);
    dispatcher = app.get(PUSH_DISPATCHER);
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
    await dispatcher.settled();
    transport.sent.length = 0;
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
  });

  afterAll(async () => {
    await dispatcher?.settled();
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('registers the signed-in installation only, idempotently', async () => {
    const first = await register(alice, { token: token('alice') }).expect(200);
    expect(first.body).toMatchObject({
      installationId: alice.installationId,
      platform: 'android',
      enabled: true,
      tokenValid: true,
    });
    expect(first.headers['cache-control']).toContain('no-store');
    await register(alice, { token: token('alice'), enabled: false }).expect(
      200,
    );
    const { rows } = await pool.query(
      `SELECT enabled FROM push_devices d JOIN users u ON u.id = d.user_id WHERE u.id = $1`,
      [alice.id],
    );
    expect(rows).toEqual([{ enabled: false }]);
    const other = await register(
      alice,
      { token: token('x') },
      randomUUID(),
    ).expect(403);
    expect(other.body.code).toBe('INSTALLATION_MISMATCH');
    const bad = await register(alice, { token: 'not-a-token' }).expect(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    await http()
      .put(`/v1/me/push-devices/${alice.installationId}`)
      .send({ token: token('anon'), platform: 'android', enabled: true })
      .expect(401);
  });

  it('pushes seat requests, decisions and withdrawals to the right devices', async () => {
    await register(host, { token: token('host') }).expect(200);
    await register(alice, { token: token('alice') }).expect(200);
    const id = await game();
    await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(alice.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    await dispatcher.settled();
    expect(sentTo('host')).toMatchObject([
      {
        title: 'New request',
        body: 'Alice asked to join Pauper league',
        data: { type: 'request.received', session: { id } },
      },
    ]);
    // Alice gets her own outcome as a data-only update.
    expect(sentTo('alice')).toMatchObject([
      {
        _contentAvailable: true,
        data: {
          type: 'operation.completed',
          operation: { action: 'session.request', status: 'succeeded' },
        },
      },
    ]);
    expect(JSON.stringify(transport.sent)).not.toMatch(/Via Roma|45\.4701/);

    const requestId = (
      await http().get(`/v1/sessions/${id}/participants`).set(host.auth)
    ).body.participants[0].id as string;
    transport.sent.length = 0;
    await http()
      .patch(`/v1/sessions/${id}/requests/${requestId}`)
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ decision: 'approve', expectedVersion: 2 })
      .expect(200);
    await dispatcher.settled();
    expect(sentTo('alice').map((m) => m.data.type)).toEqual([
      'request.approved',
    ]);

    transport.sent.length = 0;
    await http()
      .delete(`/v1/sessions/${id}/participation`)
      .set(alice.auth)
      .expect(200);
    await dispatcher.settled();
    expect(sentTo('host').map((m) => m.data.type)).toEqual([
      'request.withdrawn',
    ]);
    const { rows } = await pool.query<{ status: string }>(
      `SELECT DISTINCT status FROM push_deliveries`,
    );
    expect(rows).toEqual([{ status: 'delivered' }]);
  });

  it('pushes edits and cancellations to members, honouring the preference', async () => {
    await register(alice, { token: token('alice') }).expect(200);
    const id = await game();
    await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(alice.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    await dispatcher.settled();
    transport.sent.length = 0;
    await http()
      .patch(`/v1/sessions/${id}`)
      .set(host.auth)
      .send({ expectedVersion: 2, title: 'Pauper league finals' })
      .expect(200);
    await dispatcher.settled();
    expect(sentTo('alice')).toMatchObject([
      {
        title: 'Game updated',
        data: {
          type: 'session.updated',
          session: { title: 'Pauper league finals' },
        },
      },
    ]);
    // Push off: the inbox still records the cancellation, nothing is sent.
    await register(alice, { token: token('alice'), enabled: false }).expect(
      200,
    );
    transport.sent.length = 0;
    await http().post(`/v1/sessions/${id}/cancel`).set(host.auth).expect(200);
    await dispatcher.settled();
    expect(sentTo('alice')).toEqual([]);
    const inbox = await http()
      .get('/v1/me/notifications')
      .set(alice.auth)
      .expect(200);
    expect(inbox.body.items[0].type).toBe('session.cancelled');
  });

  it('removes the association on delete, logout and account switch', async () => {
    const bob = await signIn(app, issuer, { displayName: 'Bob' });
    await register(bob, { token: token('bob') }).expect(200);
    await http()
      .delete(`/v1/me/push-devices/${bob.installationId}`)
      .set(bob.auth)
      .expect(204);
    await http()
      .delete(`/v1/me/push-devices/${bob.installationId}`)
      .set(bob.auth)
      .expect(204);
    const count = async () =>
      (
        await pool.query(`SELECT 1 FROM push_devices WHERE token = $1`, [
          token('bob'),
        ])
      ).rowCount;
    expect(await count()).toBe(0);

    await register(bob, { token: token('bob') }).expect(200);
    await http().post('/v1/auth/logout').set(bob.auth).expect(204);
    expect(await count()).toBe(0);

    // Same phone, another account: the installation now belongs to Carol.
    const dave = await signIn(app, issuer, { displayName: 'Dave' });
    await register(dave, { token: token('shared') }).expect(200);
    const carol = await signIn(app, issuer, {
      displayName: 'Carol',
      installationId: dave.installationId,
    });
    await register(carol, { token: token('shared') }).expect(200);
    const { rows } = await pool.query(
      `SELECT user_id FROM push_devices WHERE token = $1`,
      [token('shared')],
    );
    expect(rows).toEqual([{ user_id: carol.id }]);

    await http().post('/v1/auth/logout-all').set(carol.auth).expect(204);
    expect(
      (
        await pool.query(`SELECT 1 FROM push_devices WHERE user_id = $1`, [
          carol.id,
        ])
      ).rowCount,
    ).toBe(0);
  });
});
