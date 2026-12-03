import type { PushMessage } from './push-messages.js';

/**
 * Provider boundary for push sends and receipts. Expo in deployed
 * environments; tests inject a recording transport.
 */
export type SendOutcome =
  | { ok: true; ticketId: string }
  | { ok: false; error: string; permanent: boolean; deviceGone: boolean };

export type ReceiptOutcome =
  { ok: true } | { ok: false; error: string; deviceGone: boolean };

export interface PushTransport {
  /** One outcome per message, in order, plus any provider Retry-After. */
  send(
    messages: PushMessage[],
  ): Promise<{ outcomes: SendOutcome[]; retryAfterMs: number | null }>;
  /** Receipts known so far; IDs not yet available are absent. */
  receipts(ticketIds: string[]): Promise<Record<string, ReceiptOutcome>>;
}

/** Expo errors that a later attempt cannot fix. */
const PERMANENT = new Set([
  'DeviceNotRegistered',
  'MessageTooBig',
  'InvalidCredentials',
  'DeveloperError',
]);

export function classifyError(error: string | undefined): {
  error: string;
  permanent: boolean;
  deviceGone: boolean;
} {
  const code = error ?? 'ExpoError';
  return {
    error: code,
    permanent: PERMANENT.has(code),
    deviceGone: code === 'DeviceNotRegistered',
  };
}

/** Expo push service via expo-server-sdk (batched within Expo limits). */
export async function expoTransport(
  accessToken: string | undefined,
): Promise<PushTransport> {
  const { Expo } = await import('expo-server-sdk');
  const expo = new Expo({
    ...(accessToken ? { accessToken } : {}),
    maxConcurrentRequests: 2,
  });
  return {
    async send(messages) {
      const outcomes: SendOutcome[] = [];
      let retryAfterMs: number | null = null;
      for (const chunk of expo.chunkPushNotifications(messages)) {
        try {
          const tickets = await expo.sendPushNotificationsAsync(chunk);
          for (const ticket of tickets)
            outcomes.push(
              ticket.status === 'ok'
                ? { ok: true, ticketId: ticket.id }
                : { ok: false, ...classifyError(ticket.details?.error) },
            );
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 429) retryAfterMs = 60_000;
          for (let i = 0; i < chunk.length; i += 1)
            outcomes.push({
              ok: false,
              error: 'TransportError',
              permanent: false,
              deviceGone: false,
            });
        }
      }
      return { outcomes, retryAfterMs };
    },
    async receipts(ticketIds) {
      const out: Record<string, ReceiptOutcome> = {};
      for (const chunk of expo.chunkPushNotificationReceiptIds(ticketIds)) {
        const receipts = await expo.getPushNotificationReceiptsAsync(chunk);
        for (const [id, receipt] of Object.entries(receipts)) {
          if (receipt.status === 'ok') out[id] = { ok: true };
          else {
            const { error, deviceGone } = classifyError(receipt.details?.error);
            out[id] = { ok: false, error, deviceGone };
          }
        }
      }
      return out;
    },
  };
}
