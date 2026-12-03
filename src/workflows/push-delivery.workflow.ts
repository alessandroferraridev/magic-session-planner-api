import { sleep } from 'workflow';
import { stepDatabaseConfig } from '../commands/step-database-config.js';
import {
  createPgPool,
  pgTransactionRunner,
} from '../commands/pg-transaction.js';
import {
  abandonDeliveries,
  checkReceipts,
  prepareDeliveries,
  PUSH_DELIVERY,
  sendDeliveries,
  type PushSource,
} from '../push/push-delivery.js';
import { expoTransport } from '../push/push-transport.js';

/**
 * Bounded best-effort push delivery for one committed change
 * (delivery-and-recovery.md "Bounded push execution"). Arguments and step
 * results carry only IDs and counts; messages are built inside steps from the
 * current committed state, after rechecking the device association.
 */
export async function pushDeliveryWorkflow(source: PushSource): Promise<{
  deliveries: number;
}> {
  'use workflow';
  const ids = await preparePushStep(source);
  if (ids.length === 0) return { deliveries: 0 };
  let pending = ids;
  let waited = 0;
  for (let attempt = 1; pending.length > 0; attempt += 1) {
    const { retry, delayMs } = await sendPushStep(pending, attempt);
    pending = retry;
    if (pending.length === 0) break;
    if (waited + delayMs > PUSH_DELIVERY.deadlineMs) {
      await abandonPushStep(pending);
      break;
    }
    waited += delayMs;
    await sleep(delayMs);
  }
  await sleep(PUSH_DELIVERY.receiptDelayMs);
  const missing = await receiptPushStep(ids, false);
  if (missing > 0) {
    await sleep(PUSH_DELIVERY.secondReceiptDelayMs);
    await receiptPushStep(ids, true);
  }
  return { deliveries: ids.length };
}

let pool: ReturnType<typeof createPgPool> | undefined;
function transaction() {
  pool ??= createPgPool(stepDatabaseConfig(process.env));
  return pgTransactionRunner(pool);
}

async function preparePushStep(source: PushSource): Promise<string[]> {
  'use step';
  return prepareDeliveries(transaction(), source, new Date());
}

async function sendPushStep(
  ids: string[],
  attempt: number,
): Promise<{ retry: string[]; delayMs: number }> {
  'use step';
  return sendDeliveries(
    transaction(),
    ids,
    await expoTransport(process.env.EXPO_ACCESS_TOKEN),
    attempt,
    new Date(),
  );
}
// A crashed send step is retried by the runtime; the provider call itself is
// covered by the bounded attempts above.
sendPushStep.maxRetries = 2;

async function receiptPushStep(ids: string[], final: boolean): Promise<number> {
  'use step';
  return checkReceipts(
    transaction(),
    ids,
    await expoTransport(process.env.EXPO_ACCESS_TOKEN),
    final,
    new Date(),
  );
}
receiptPushStep.maxRetries = 2;

async function abandonPushStep(ids: string[]): Promise<void> {
  'use step';
  await abandonDeliveries(transaction(), ids, new Date());
}
