import type { Sql } from '../commands/command-store.js';

/**
 * Collects the event IDs recorded inside one business transaction, so the
 * caller can dispatch their pushes after commit (delivery-and-recovery.md:
 * dispatch never polls the notification table). Keyed by the transaction's
 * Sql handle; framework-free so Workflow steps can use it.
 */
const sinks = new WeakMap<Sql, Set<string>>();

/** Starts collecting for this transaction and returns the live set. */
export function collectEvents(tx: Sql): Set<string> {
  const events = new Set<string>();
  sinks.set(tx, events);
  return events;
}

export function recordEvent(tx: Sql, eventId: string): void {
  sinks.get(tx)?.add(eventId);
}

/** Forgets events recorded after a rollback to a savepoint. */
export function discardEvents(tx: Sql): void {
  sinks.get(tx)?.clear();
}
