import type {
  NotificationPayload,
  NotificationType,
} from '../notifications/notifications-store.js';

/**
 * Push envelopes (delivery-and-recovery.md "Notification contract"): event ID,
 * recipient revision and a small complete safe projection, below 4 KiB once
 * serialized. No address, venue, credential or command input ever enters a
 * push. Projections too large fall back to a typed invalidation.
 */
export const PUSH_LIMITS = { envelopeBytes: 4096 } as const;

export type Locale = 'en' | 'it';

export interface PushMessage {
  to: string;
  title?: string;
  body?: string;
  data: Record<string, unknown>;
  priority: 'default' | 'high';
  sound?: 'default';
  /** Data-only updates for the foreground listener (no alert). */
  _contentAvailable?: boolean;
}

export interface NotificationSource {
  id: string;
  event_id: string;
  revision: string | number;
  type: NotificationType;
  payload: NotificationPayload;
  created_at: Date;
  locale: Locale;
}

export interface OperationSource {
  id: string;
  action: string;
  targetId: string | null;
  status: string;
  errorCode: string | null;
  syncRevision: number | null;
  result: unknown;
}

const TEXT: Record<
  Locale,
  Record<NotificationType, (title: string, actor: string) => [string, string]>
> = {
  en: {
    'request.received': (t, a) => ['New request', `${a} asked to join ${t}`],
    'request.approved': (t) => ['Request approved', `You are in: ${t}`],
    'request.rejected': (t) => [
      'Request declined',
      `The host declined your request for ${t}`,
    ],
    'request.withdrawn': (t, a) => ['A player left', `${a} left ${t}`],
    'session.updated': (t) => ['Game updated', `${t} has changed`],
    'session.cancelled': (t) => ['Game cancelled', `${t} was cancelled`],
    'membership.ended': (t) => [
      'Seat no longer available',
      `You are no longer taking part in ${t}`,
    ],
  },
  it: {
    'request.received': (t, a) => [
      'Nuova richiesta',
      `${a} vuole partecipare a ${t}`,
    ],
    'request.approved': (t) => ['Richiesta approvata', `Sei dentro: ${t}`],
    'request.rejected': (t) => [
      'Richiesta rifiutata',
      `L'host non ha accettato la tua richiesta per ${t}`,
    ],
    'request.withdrawn': (t, a) => [
      'Un giocatore si è ritirato',
      `${a} ha lasciato ${t}`,
    ],
    'session.updated': (t) => ['Partita aggiornata', `${t} è cambiata`],
    'session.cancelled': (t) => ['Partita annullata', `${t} è stata annullata`],
    'membership.ended': (t) => [
      'Posto non più disponibile',
      `Non partecipi più a ${t}`,
    ],
  },
};

const FALLBACK_ACTOR: Record<Locale, string> = {
  en: 'A player',
  it: 'Un giocatore',
};

export const envelopeSize = (message: PushMessage) =>
  Buffer.byteLength(JSON.stringify(message), 'utf8');

export function notificationMessage(
  token: string,
  source: NotificationSource,
): PushMessage {
  const session = source.payload.session;
  const actor = source.payload.actorName ?? FALLBACK_ACTOR[source.locale];
  const [title, body] = TEXT[source.locale][source.type](session.title, actor);
  const base = {
    eventId: source.event_id,
    scope: 'user',
    revision: Number(source.revision),
    type: source.type,
  };
  const full: PushMessage = {
    to: token,
    title,
    body,
    priority: 'high',
    sound: 'default',
    data: {
      ...base,
      notification: {
        id: source.id,
        type: source.type,
        actorName: source.payload.actorName,
        createdAt: source.created_at.toISOString(),
      },
      session,
    },
  };
  if (envelopeSize(full) <= PUSH_LIMITS.envelopeBytes) return full;
  // Too large: a typed invalidation; details load on explicit navigation.
  return {
    to: token,
    title: TEXT[source.locale][source.type]('', '')[0],
    priority: 'high',
    sound: 'default',
    data: {
      ...base,
      notification: { id: source.id, type: source.type },
      invalidate: { resource: 'session', id: session.id },
    },
  };
}

/** Command outcome for the actor's foreground listener (data only). */
export function operationMessage(
  token: string,
  op: OperationSource,
): PushMessage {
  const result = op.result as Record<string, unknown> | null;
  const ids =
    op.status === 'succeeded' && result
      ? Object.fromEntries(
          Object.entries(result).filter(
            ([key, value]) => key.endsWith('Id') && typeof value === 'string',
          ),
        )
      : null;
  return {
    to: token,
    priority: 'high',
    _contentAvailable: true,
    data: {
      eventId: `${op.id}:${op.status}`,
      scope: 'user',
      revision: op.syncRevision,
      type: 'operation.completed',
      operation: {
        operationId: op.id,
        action: op.action,
        targetId: op.targetId,
        status: op.status,
        errorCode: op.errorCode,
        result: ids,
      },
    },
  };
}
