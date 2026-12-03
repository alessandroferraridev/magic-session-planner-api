import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import {
  abandonDeliveries,
  checkReceipts,
  commandPushSource,
  prepareDeliveries,
  PUSH_DELIVERY,
  sendDeliveries,
} from '../../src/push/push-delivery.js';
import type { PushMessage } from '../../src/push/push-messages.js';
import {
  removeSessionDevices,
  upsertDevice,
} from '../../src/push/push-store.js';
import type {
  PushTransport,
  ReceiptOutcome,
  SendOutcome,
} from '../../src/push/push-transport.js';
import { migrate } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

/** Scripted provider: per-token send outcomes and per-ticket receipts. */
class ScriptedTransport implements PushTransport {
  sent: PushMessage[] = [];
  sendScript = new Map<string, SendOutcome[]>();
  receiptScript = new Map<string, ReceiptOutcome>();
  retryAfterMs: number | null = null;
  private seq = 0;

  async send(messages: PushMessage[]) {
    this.sent.push(...messages);
    return {
      outcomes: messages.map(
        (m): SendOutcome =>
          this.sendScript.get(m.to)?.shift() ?? {
            ok: true,
            ticketId: `${m.to}#${(this.seq += 1)}`,
          },
      ),
      retryAfterMs: this.retryAfterMs,
    };
  }

  async receipts(ids: string[]) {
    return Object.fromEntries(
      ids.flatMap((id) => {
        const receipt = this.receiptScript.get(id.split('#')[0] as string);
        return receipt ? [[id, receipt]] : [];
      }),
    );
  }
}

const transient: SendOutcome = {
  ok: false,
  error: 'MessageRateExceeded',
  permanent: false,
  deviceGone: false,
};
const gone: SendOutcome = {
  ok: false,
  error: 'DeviceNotRegistered',
  permanent: true,
  deviceGone: true,
};

describe('bounded push delivery (real PostgreSQL)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tx: TransactionRunner;
  let transport: ScriptedTransport;
  const now = () => new Date();

  const user = async (status = 'active', locale = 'it') => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO users (id, status, preferred_locale, display_name, created_at, updated_at, last_authenticated_at)
       VALUES ($1, $2, $3, 'Player', now(), now(), now())`,
      [id, status, locale],
    );
    return id;
  };
  const device = async (
    userId: string,
    token: string,
    options: { enabled?: boolean; revoked?: boolean } = {},
  ) => {
    const sessionId = randomUUID();
    const installation = `inst-${randomUUID()}`;
    await pool.query(
      `INSERT INTO auth_sessions (id, user_id, installation_hash, platform, created_at, last_used_at, absolute_expires_at, revoked_at)
       VALUES ($1, $2, $3, 'android', now(), now(), now() + interval '30 days', $4)`,
      [sessionId, userId, installation, options.revoked ? new Date() : null],
    );
    const row = await tx((t) =>
      upsertDevice(
        t,
        {
          userId,
          authSessionId: sessionId,
          installationHash: installation,
          token,
          platform: 'android',
          enabled: options.enabled ?? true,
        },
        new Date(),
      ),
    );
    return { id: row.id, sessionId, installation };
  };
  const event = async (recipients: string[]) => {
    const eventId = randomUUID();
    for (const [i, recipient] of recipients.entries())
      await pool.query(
        `INSERT INTO notifications (recipient_id, event_id, revision, type, payload, created_at)
         VALUES ($1, $2, $3, 'request.approved', $4, now())`,
        [
          recipient,
          eventId,
          i + 1,
          JSON.stringify({
            session: {
              id: randomUUID(),
              title: 'Modern night',
              lifecycle: 'published',
              startsAt: new Date().toISOString(),
              timezone: 'Europe/Rome',
              city: 'Milano',
              version: 2,
              availableSeats: 1,
            },
            actorName: 'Host',
          }),
        ],
      );
    return eventId;
  };
  const statuses = async (ids: string[]) =>
    (
      await pool.query<{ status: string; error_code: string | null }>(
        `SELECT status, error_code FROM push_deliveries WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [ids],
      )
    ).rows;

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.url, testConfig(db.url));
    pool = new pg.Pool({ connectionString: db.url, max: 4 });
    tx = pgTransactionRunner(pool);
  });

  beforeEach(() => {
    transport = new ScriptedTransport();
  });

  afterAll(async () => {
    await pool?.end();
    await db?.drop();
  });

  it('delivers only to eligible devices and confirms receipts', async () => {
    const alice = await user('active', 'it');
    const bob = await user('active', 'en');
    const suspended = await user('suspended');
    await device(alice, 'ExpoPushToken[alice]');
    await device(bob, 'ExpoPushToken[bob]');
    await device(bob, 'ExpoPushToken[bob-off]', { enabled: false });
    await device(bob, 'ExpoPushToken[bob-old]', { revoked: true });
    await device(suspended, 'ExpoPushToken[gone-user]');
    const eventId = await event([alice, bob, suspended]);

    const ids = await prepareDeliveries(tx, { eventIds: [eventId] }, now());
    expect(ids).toHaveLength(2);
    // Repeating the step creates nothing new.
    expect(await prepareDeliveries(tx, { eventIds: [eventId] }, now())).toEqual(
      ids,
    );
    const sent = await sendDeliveries(tx, ids, transport, 1, now());
    expect(sent).toEqual({ retry: [], delayMs: 0 });
    expect(
      transport.sent
        .map((m) => [m.to, m.title])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['ExpoPushToken[alice]', 'Richiesta approvata'],
      ['ExpoPushToken[bob]', 'Request approved'],
    ]);
    transport.receiptScript.set('ExpoPushToken[alice]', { ok: true });
    expect(await checkReceipts(tx, ids, transport, false, now())).toBe(1);
    expect(await checkReceipts(tx, ids, transport, true, now())).toBe(1);
    expect(
      (await statuses(ids))
        .map((r) => r.status)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(['delivered', 'unknown']);
    // Sending again does nothing: only pending deliveries are attempted.
    await sendDeliveries(tx, ids, transport, 1, now());
    expect(transport.sent).toHaveLength(2);
  });

  it('retries transient errors at most five times, then gives up as unknown', async () => {
    const alice = await user();
    await device(alice, 'ExpoPushToken[flaky]');
    transport.sendScript.set(
      'ExpoPushToken[flaky]',
      Array.from({ length: 5 }, () => transient),
    );
    transport.retryAfterMs = 120_000;
    const ids = await prepareDeliveries(
      tx,
      { eventIds: [await event([alice])] },
      now(),
    );
    let pending = ids;
    const delays: number[] = [];
    for (let attempt = 1; pending.length > 0; attempt += 1) {
      const step = await sendDeliveries(tx, pending, transport, attempt, now());
      pending = step.retry;
      if (pending.length) delays.push(step.delayMs);
    }
    expect(transport.sent).toHaveLength(PUSH_DELIVERY.maxAttempts);
    expect(delays).toHaveLength(4);
    expect(delays[0]).toBe(120_000);
    expect(await statuses(ids)).toEqual([
      { status: 'unknown', error_code: 'MessageRateExceeded' },
    ]);
  });

  it('never retries permanent errors and disables unregistered tokens', async () => {
    const alice = await user();
    const phone = await device(alice, 'ExpoPushToken[old-phone]');
    transport.sendScript.set('ExpoPushToken[old-phone]', [gone]);
    const first = await prepareDeliveries(
      tx,
      { eventIds: [await event([alice])] },
      now(),
    );
    expect(await sendDeliveries(tx, first, transport, 1, now())).toEqual({
      retry: [],
      delayMs: 0,
    });
    expect(await statuses(first)).toEqual([
      { status: 'failed', error_code: 'DeviceNotRegistered' },
    ]);
    const { rows } = await pool.query(
      `SELECT disabled_reason FROM push_devices WHERE id = $1`,
      [phone.id],
    );
    expect(rows[0].disabled_reason).toBe('DeviceNotRegistered');
    // A disabled token gets no further deliveries until it registers again.
    expect(
      await prepareDeliveries(tx, { eventIds: [await event([alice])] }, now()),
    ).toEqual([]);
  });

  it('handles failed receipts and skips devices revoked before the send', async () => {
    const alice = await user();
    const phone = await device(alice, 'ExpoPushToken[receipt]');
    const ids = await prepareDeliveries(
      tx,
      { eventIds: [await event([alice])] },
      now(),
    );
    await sendDeliveries(tx, ids, transport, 1, now());
    transport.receiptScript.set('ExpoPushToken[receipt]', {
      ok: false,
      error: 'DeviceNotRegistered',
      deviceGone: true,
    });
    expect(await checkReceipts(tx, ids, transport, false, now())).toBe(0);
    expect(await statuses(ids)).toEqual([
      { status: 'failed', error_code: 'DeviceNotRegistered' },
    ]);

    const bob = await user();
    const tablet = await device(bob, 'ExpoPushToken[logout]');
    const later = await prepareDeliveries(
      tx,
      { eventIds: [await event([bob])] },
      now(),
    );
    // Logout between preparation and send: the association is gone.
    await tx((t) => removeSessionDevices(t, [tablet.sessionId]));
    await sendDeliveries(tx, later, transport, 1, now());
    expect(await statuses(later)).toEqual([]);
    expect(phone.id).not.toBe(tablet.id);

    const carol = await user();
    const watch = await device(carol, 'ExpoPushToken[suspend]');
    const queued = await prepareDeliveries(
      tx,
      { eventIds: [await event([carol])] },
      now(),
    );
    await pool.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [
      carol,
    ]);
    await sendDeliveries(tx, queued, transport, 1, now());
    expect(await statuses(queued)).toEqual([
      { status: 'failed', error_code: 'NOT_ELIGIBLE' },
    ]);
    expect(watch.id).toBeDefined();
  });

  it('pushes command outcomes to the actor and abandons work past the deadline', async () => {
    const alice = await user();
    await device(alice, 'ExpoPushToken[actor]');
    const opId = randomUUID();
    const eventId = await event([alice]);
    await pool.query(
      `INSERT INTO command_operations (id, actor_key, idempotency_key, action, request_digest, status, prepared_at, execution_deadline_at, completed_at, target_id, sync_revision, result, event_ids)
       VALUES ($1, $2, $3, 'session.request', 'd', 'succeeded', now(), now(), now(), $4, 5, $5, $6)`,
      [
        opId,
        alice,
        randomUUID(),
        randomUUID(),
        JSON.stringify({ sessionId: 's', participationId: 'p' }),
        [eventId],
      ],
    );
    const source = await commandPushSource(tx, opId);
    expect(source).toEqual({ eventIds: [eventId], operationIds: [opId] });
    expect(await commandPushSource(tx, randomUUID())).toEqual({});
    const ids = await prepareDeliveries(
      tx,
      { ...source, operationIds: [opId, 'not-a-uuid', randomUUID()] },
      now(),
    );
    expect(ids).toHaveLength(2);
    transport.sendScript.set('ExpoPushToken[actor]', [transient, transient]);
    const step = await sendDeliveries(tx, ids, transport, 1, now());
    expect(step.retry).toHaveLength(2);
    expect(
      transport.sent.some((m) => m.data.type === 'operation.completed'),
    ).toBe(true);
    await abandonDeliveries(tx, step.retry, now());
    expect((await statuses(ids)).map((r) => r.error_code)).toEqual([
      'DEADLINE',
      'DEADLINE',
    ]);
    // Nothing to check or send any more.
    expect(await checkReceipts(tx, ids, transport, true, now())).toBe(0);
    expect(await sendDeliveries(tx, ids, transport, 2, now())).toEqual({
      retry: [],
      delayMs: 0,
    });
  });

  it('reports a vanished source and keeps one association per installation and token', async () => {
    const alice = await user();
    const bob = await user();
    const phone = await device(alice, 'ExpoPushToken[shared]');
    const eventId = await event([alice]);
    const ids = await prepareDeliveries(tx, { eventIds: [eventId] }, now());
    await pool.query(
      `UPDATE push_deliveries SET notification_id = NULL, operation_id = $2 WHERE id = $1`,
      [ids[0], randomUUID()],
    );
    await sendDeliveries(tx, ids, transport, 1, now());
    expect(await statuses(ids)).toEqual([
      { status: 'failed', error_code: 'SOURCE_GONE' },
    ]);
    // Bob signs in on the same installation: the association moves to him.
    await pool.query(
      `INSERT INTO auth_sessions (id, user_id, installation_hash, platform, created_at, last_used_at, absolute_expires_at)
       SELECT $1, $2, installation_hash, 'android', now(), now(), now() + interval '30 days'
         FROM auth_sessions WHERE id = $3`,
      [randomUUID(), bob, phone.sessionId],
    );
    const { rows: sessions } = await pool.query<{ id: string }>(
      `SELECT id FROM auth_sessions WHERE user_id = $1`,
      [bob],
    );
    await tx((t) =>
      upsertDevice(
        t,
        {
          userId: bob,
          authSessionId: (sessions[0] as { id: string }).id,
          installationHash: phone.installation,
          token: 'ExpoPushToken[shared]',
          platform: 'android',
          enabled: true,
        },
        new Date(),
      ),
    );
    const { rows } = await pool.query(
      `SELECT user_id FROM push_devices WHERE token = 'ExpoPushToken[shared]'`,
    );
    expect(rows).toEqual([{ user_id: bob }]);
    // The same token from a new installation replaces the old row.
    await device(bob, 'ExpoPushToken[shared]');
    const { rows: again } = await pool.query(
      `SELECT installation_hash FROM push_devices WHERE token = 'ExpoPushToken[shared]'`,
    );
    expect(again).toHaveLength(1);
    expect(again[0].installation_hash).not.toBe(phone.installation);
  });
});
