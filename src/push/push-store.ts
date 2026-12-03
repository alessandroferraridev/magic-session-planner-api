import type { Sql } from '../commands/command-store.js';

/** Framework-free SQL for push devices and delivery diagnostics. */

export type PushPlatform = 'android' | 'ios';

export interface PushDeviceRow {
  id: string;
  user_id: string;
  auth_session_id: string;
  installation_hash: string;
  token: string;
  platform: PushPlatform;
  enabled: boolean;
  disabled_reason: string | null;
  created_at: Date;
  updated_at: Date;
  last_seen_at: Date;
}

export type DeliveryStatus =
  'pending' | 'sent' | 'delivered' | 'failed' | 'unknown';

export interface DeliveryRow {
  id: string;
  device_id: string;
  notification_id: string | null;
  operation_id: string | null;
  status: DeliveryStatus;
  attempts: number;
  ticket_id: string | null;
  error_code: string | null;
}

/** Installation hash of the auth session behind the current request. */
export async function sessionInstallation(
  tx: Sql,
  authSessionId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ installation_hash: string }>(
    `SELECT installation_hash FROM auth_sessions WHERE id = $1 AND revoked_at IS NULL`,
    [authSessionId],
  );
  return rows[0]?.installation_hash ?? null;
}

/**
 * Binds this installation to the current user and auth session (an account
 * switch rebinds it atomically). A token reused by another installation moves
 * here. Re-registration renews last_seen_at and clears an invalid-token mark.
 */
export async function upsertDevice(
  tx: Sql,
  input: {
    userId: string;
    authSessionId: string;
    installationHash: string;
    token: string;
    platform: PushPlatform;
    enabled: boolean;
  },
  now: Date,
): Promise<PushDeviceRow> {
  await tx.query(
    `DELETE FROM push_devices WHERE token = $1 AND installation_hash <> $2`,
    [input.token, input.installationHash],
  );
  const { rows } = await tx.query<PushDeviceRow>(
    `INSERT INTO push_devices
       (user_id, auth_session_id, installation_hash, token, platform, enabled,
        created_at, updated_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $7)
     ON CONFLICT (installation_hash) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       auth_session_id = EXCLUDED.auth_session_id,
       token = EXCLUDED.token,
       platform = EXCLUDED.platform,
       enabled = EXCLUDED.enabled,
       disabled_reason = NULL,
       updated_at = EXCLUDED.updated_at,
       last_seen_at = EXCLUDED.last_seen_at
     RETURNING *`,
    [
      input.userId,
      input.authSessionId,
      input.installationHash,
      input.token,
      input.platform,
      input.enabled,
      now,
    ],
  );
  return rows[0] as PushDeviceRow;
}

export async function removeDevice(
  tx: Sql,
  userId: string,
  installationHash: string,
): Promise<void> {
  await tx.query(
    `DELETE FROM push_devices WHERE user_id = $1 AND installation_hash = $2`,
    [userId, installationHash],
  );
}

/** Removes the associations of revoked auth sessions (logout, revocation). */
export async function removeSessionDevices(
  tx: Sql,
  authSessionIds: string[],
): Promise<void> {
  if (authSessionIds.length === 0) return;
  await tx.query(
    `DELETE FROM push_devices WHERE auth_session_id = ANY($1::uuid[])`,
    [authSessionIds],
  );
}

/**
 * Devices that may receive a user's pushes right now: enabled, valid token,
 * a live auth session and an active account. Rechecked before every send.
 */
const ELIGIBLE = `
  d.enabled AND d.disabled_reason IS NULL
  AND s.revoked_at IS NULL AND s.absolute_expires_at > $NOW
  AND u.status = 'active'`;

export async function eligibleDevices(
  tx: Sql,
  userIds: string[],
  now: Date,
): Promise<{ id: string; user_id: string }[]> {
  if (userIds.length === 0) return [];
  const { rows } = await tx.query<{ id: string; user_id: string }>(
    `SELECT d.id, d.user_id FROM push_devices d
       JOIN auth_sessions s ON s.id = d.auth_session_id
       JOIN users u ON u.id = d.user_id
      WHERE d.user_id = ANY($1::uuid[]) AND ${ELIGIBLE.replace('$NOW', '$2')}
      ORDER BY d.id`,
    [userIds, now],
  );
  return rows;
}

/** Creates pending deliveries; existing (source, device) pairs are kept. */
export async function insertDeliveries(
  tx: Sql,
  items: {
    deviceId: string;
    notificationId?: string;
    operationId?: string;
  }[],
  now: Date,
): Promise<void> {
  for (const item of items)
    await tx.query(
      `INSERT INTO push_deliveries
         (device_id, notification_id, operation_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'pending', $4, $4)
       ON CONFLICT DO NOTHING`,
      [
        item.deviceId,
        item.notificationId ?? null,
        item.operationId ?? null,
        now,
      ],
    );
}

/** Delivery IDs for the given sources (stable order). */
export async function deliveriesFor(
  tx: Sql,
  notificationIds: string[],
  operationIds: string[],
): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM push_deliveries
      WHERE notification_id = ANY($1::uuid[]) OR operation_id = ANY($2::uuid[])
      ORDER BY id`,
    [notificationIds, operationIds],
  );
  return rows.map((r) => r.id);
}

export interface SendCandidate extends DeliveryRow {
  token: string;
  eligible: boolean;
}

/** Locks the listed deliveries still pending, with their device state. */
export async function lockPending(
  tx: Sql,
  ids: string[],
  now: Date,
): Promise<SendCandidate[]> {
  if (ids.length === 0) return [];
  const { rows } = await tx.query<SendCandidate>(
    `SELECT p.*, d.token,
            (${ELIGIBLE.replace('$NOW', '$2')}) AS eligible
       FROM push_deliveries p
       JOIN push_devices d ON d.id = p.device_id
       JOIN auth_sessions s ON s.id = d.auth_session_id
       JOIN users u ON u.id = d.user_id
      WHERE p.id = ANY($1::uuid[]) AND p.status = 'pending'
      ORDER BY p.id
      FOR UPDATE OF p SKIP LOCKED`,
    [ids, now],
  );
  return rows;
}

export async function setDelivery(
  tx: Sql,
  id: string,
  change: {
    status: DeliveryStatus;
    attempted?: boolean;
    ticketId?: string | null;
    errorCode?: string | null;
  },
  now: Date,
): Promise<void> {
  await tx.query(
    `UPDATE push_deliveries SET
       status = $2,
       attempts = attempts + $3,
       ticket_id = COALESCE($4, ticket_id),
       error_code = $5,
       updated_at = $6
     WHERE id = $1`,
    [
      id,
      change.status,
      change.attempted ? 1 : 0,
      change.ticketId ?? null,
      change.errorCode ?? null,
      now,
    ],
  );
}

/** Marks a token invalid (Expo DeviceNotRegistered): no further sends. */
export async function disableDevice(tx: Sql, deliveryId: string, now: Date) {
  await tx.query(
    `UPDATE push_devices SET disabled_reason = 'DeviceNotRegistered', updated_at = $2
      WHERE id = (SELECT device_id FROM push_deliveries WHERE id = $1)`,
    [deliveryId, now],
  );
}

/** Sent deliveries awaiting a receipt among the listed IDs. */
export async function awaitingReceipt(
  tx: Sql,
  ids: string[],
): Promise<DeliveryRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await tx.query<DeliveryRow>(
    `SELECT * FROM push_deliveries
      WHERE id = ANY($1::uuid[]) AND status = 'sent' AND ticket_id IS NOT NULL
      ORDER BY id`,
    [ids],
  );
  return rows;
}
