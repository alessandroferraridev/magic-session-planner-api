import { describe, expect, it } from '@jest/globals';
import { PUSH_DELIVERY, retryDelayMs, hasPushWork } from './push-delivery.js';
import {
  envelopeSize,
  notificationMessage,
  operationMessage,
  PUSH_LIMITS,
  type NotificationSource,
} from './push-messages.js';
import { classifyError } from './push-transport.js';

const session = {
  id: '0190f5e2-1c2b-7abc-8def-000000000001',
  title: 'Commander night',
  lifecycle: 'published',
  startsAt: '2026-12-10T19:00:00.000Z',
  timezone: 'Europe/Rome',
  city: 'Milano',
  version: 3,
  availableSeats: 2,
};
const source = (
  overrides: Partial<NotificationSource> = {},
): NotificationSource => ({
  id: 'n-1',
  event_id: 'e-1',
  revision: '7',
  type: 'request.received',
  payload: { session, actorName: 'Alice' },
  created_at: new Date('2026-12-03T10:00:00Z'),
  locale: 'it',
  ...overrides,
});

describe('push messages', () => {
  it('builds a localized alert with a safe projection and the recipient revision', () => {
    const it = notificationMessage('ExpoPushToken[a]', source());
    expect(it).toMatchObject({
      to: 'ExpoPushToken[a]',
      title: 'Nuova richiesta',
      body: 'Alice vuole partecipare a Commander night',
      priority: 'high',
      data: {
        eventId: 'e-1',
        revision: 7,
        type: 'request.received',
        notification: { id: 'n-1', actorName: 'Alice' },
        session,
      },
    });
    const en = notificationMessage(
      't',
      source({ locale: 'en', payload: { session, actorName: null } }),
    );
    expect(en.body).toBe('A player asked to join Commander night');
    // Nothing private: the projection has no venue or address fields.
    expect(JSON.stringify(en)).not.toMatch(/address|venue|latitude/i);
  });

  it.each([
    ['request.approved', 'Richiesta approvata'],
    ['request.rejected', 'Richiesta rifiutata'],
    ['request.withdrawn', 'Un giocatore si è ritirato'],
    ['session.updated', 'Partita aggiornata'],
    ['session.cancelled', 'Partita annullata'],
  ] as const)('has Italian text for %s', (type, title) => {
    expect(notificationMessage('t', source({ type })).title).toBe(title);
  });

  it.each([
    'request.received',
    'request.approved',
    'request.rejected',
    'request.withdrawn',
    'session.updated',
    'session.cancelled',
  ] as const)('has English text for %s', (type) => {
    const message = notificationMessage('t', source({ type, locale: 'en' }));
    expect(message.title).toMatch(/^[A-Z]/);
    expect(message.body).toContain('Commander night');
  });

  it('falls back to a typed invalidation above the 4 KiB envelope', () => {
    const huge = source({
      payload: {
        session: { ...session, title: 'x'.repeat(5000) },
        actorName: 'A',
      },
    });
    const message = notificationMessage('t', huge);
    expect(envelopeSize(message)).toBeLessThanOrEqual(
      PUSH_LIMITS.envelopeBytes,
    );
    expect(message.data).toEqual({
      eventId: 'e-1',
      scope: 'user',
      revision: 7,
      type: 'request.received',
      notification: { id: 'n-1', type: 'request.received' },
      invalidate: { resource: 'session', id: session.id },
    });
  });

  it('sends command outcomes as data-only messages with result IDs only', () => {
    const op = {
      id: 'op-1',
      action: 'session.request',
      targetId: session.id,
      status: 'succeeded',
      errorCode: null,
      syncRevision: 4,
      result: { sessionId: session.id, participationId: 'p-1', note: 'x' },
    };
    const message = operationMessage('t', op);
    expect(message).toMatchObject({
      _contentAvailable: true,
      data: {
        eventId: 'op-1:succeeded',
        revision: 4,
        type: 'operation.completed',
        operation: {
          status: 'succeeded',
          result: { sessionId: session.id, participationId: 'p-1' },
        },
      },
    });
    expect(message.title).toBeUndefined();
    const rejected = operationMessage('t', {
      ...op,
      status: 'rejected',
      errorCode: 'TABLE_FULL',
      result: { status: 409 },
    });
    expect(rejected.data.operation).toMatchObject({
      errorCode: 'TABLE_FULL',
      result: null,
    });
  });
});

describe('bounded delivery policy', () => {
  it('waits about 1, 5, 15 and 60 minutes with jitter, honouring Retry-After', () => {
    const mid = () => 0.5;
    expect([1, 2, 3, 4, 9].map((a) => retryDelayMs(a, null, mid))).toEqual([
      ...PUSH_DELIVERY.retryDelaysMs,
      60 * 60_000,
    ]);
    expect(retryDelayMs(1, null, () => 0)).toBe(48_000);
    expect(retryDelayMs(1, null, () => 1)).toBe(72_000);
    expect(retryDelayMs(1, 10 * 60_000, mid)).toBe(10 * 60_000);
    expect(retryDelayMs(0, null, mid)).toBe(60_000);
  });

  it('classifies permanent and transient Expo errors', () => {
    expect(classifyError('DeviceNotRegistered')).toEqual({
      error: 'DeviceNotRegistered',
      permanent: true,
      deviceGone: true,
    });
    expect(classifyError('MessageTooBig').permanent).toBe(true);
    expect(classifyError('MessageRateExceeded').permanent).toBe(false);
    expect(classifyError(undefined)).toEqual({
      error: 'ExpoError',
      permanent: false,
      deviceGone: false,
    });
  });

  it('knows when there is nothing to deliver', () => {
    expect(hasPushWork({})).toBe(false);
    expect(hasPushWork({ eventIds: [], operationIds: [] })).toBe(false);
    expect(hasPushWork({ operationIds: ['x'] })).toBe(true);
  });
});
