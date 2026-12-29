/**
 * STEP 29-F76 / F77 — Durable shipment notification outbox repository.
 * Claim / list / retry helpers. Does not send messages on import.
 *
 * Multi-process worker claims require F76 additive columns
 * (claim_owner / claim_expires_at). In-process overlap lock is supplemental only.
 */

import {
  classifyMailerCloudError,
  classifyNimbusError,
  isNotificationEmailEnabled,
  isNotificationSmsEnabled,
  isNotificationWhatsappEnabled,
  isNotificationWorkerEnabled,
} from "./delhivery-notification-integration.js";
import { createShipmentNotificationAdapters } from "./delhivery-notification-adapters.js";
import { hydrateNotificationDispatchRows } from "./delhivery-notification-recipient.js";
import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  ISOLATED_FAKE_LIFECYCLE,
  dispatchPendingShipmentNotifications,
} from "./delhivery-lifecycle.js";

export const NOTIFICATION_OUTBOX_BATCH_DEFAULT = 20;
export const NOTIFICATION_OUTBOX_MAX_ATTEMPTS = 3;
export const NOTIFICATION_CLAIM_TTL_MS = 120_000;
/** Durable in-flight stamp set before provider call; expired ⇒ reconciliation, never auto-resend. */
export const NOTIFICATION_DISPATCH_IN_FLIGHT = "NOTIFICATION_DISPATCH_IN_FLIGHT";

function clean(value) {
  return String(value ?? "").trim();
}

function sanitizeFailureReason(value = "", limit = 180) {
  return clean(value)
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "[redacted]")
    .replace(/Token\s+[A-Za-z0-9._\-]+/gi, "[redacted]")
    .replace(/password[=:]\s*\S+/gi, "password=[redacted]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/\b[6-9]\d{9}\b/g, "[phone]")
    .slice(0, limit);
}

function sqlTimestamp(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

export const NOTIFICATION_OUTBOX_SQL = Object.freeze({
  listBase: `
    SELECT
      id,
      event_reference AS eventReference,
      order_id AS orderId,
      shipment_id AS shipmentId,
      event_type AS eventType,
      channel,
      template_reference AS templateReference,
      delivery_status AS deliveryStatus,
      attempt_count AS attemptCount,
      created_at AS createdAt,
      updated_at AS updatedAt
    FROM delhivery_notification_outbox
    WHERE (? = '' OR channel = ?)
      AND (? = '' OR delivery_status = ?)
      AND (? = '' OR CAST(order_id AS CHAR) = ? OR event_reference LIKE ?)
    ORDER BY id DESC
    LIMIT ?
  `,
  listExtended: `
    SELECT
      id,
      event_reference AS eventReference,
      order_id AS orderId,
      order_number AS orderNumber,
      shipment_id AS shipmentId,
      awb_number AS awbNumber,
      event_type AS eventType,
      channel,
      template_reference AS templateReference,
      delivery_status AS deliveryStatus,
      attempt_count AS attemptCount,
      last_error_code AS lastErrorCode,
      last_error_detail AS lastErrorDetail,
      last_attempt_at AS lastAttemptAt,
      claim_owner AS claimOwner,
      claim_expires_at AS claimExpiresAt,
      provider_accepted_at AS providerAcceptedAt,
      created_at AS createdAt,
      updated_at AS updatedAt
    FROM delhivery_notification_outbox
    WHERE (? = '' OR channel = ?)
      AND (? = '' OR delivery_status = ?)
      AND (? = '' OR CAST(order_id AS CHAR) = ? OR COALESCE(order_number,'') = ? OR COALESCE(awb_number,'') = ? OR event_reference LIKE ?)
    ORDER BY id DESC
    LIMIT ?
  `,
  loadById: `
    SELECT id, event_reference AS eventReference, order_id AS orderId, shipment_id AS shipmentId,
           event_type AS eventType, channel, template_reference AS templateReference,
           delivery_status AS deliveryStatus, attempt_count AS attemptCount,
           created_at AS createdAt, updated_at AS updatedAt
      FROM delhivery_notification_outbox
     WHERE id = ?
     LIMIT 1
  `,
  resetForRetry: `
    UPDATE delhivery_notification_outbox
       SET delivery_status = 'pending',
           claim_owner = NULL,
           claim_expires_at = NULL,
           last_error_code = NULL,
           last_error_detail = NULL,
           provider_accepted_at = NULL,
           updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND delivery_status IN ('failed', 'blocked', 'reconciliation_required')
  `,
  resetForRetryBase: `
    UPDATE delhivery_notification_outbox
       SET delivery_status = 'pending',
           updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND delivery_status IN ('failed', 'blocked', 'reconciliation_required')
  `,
});

export async function detectNotificationOutboxSchema(query) {
  if (typeof query !== "function") {
    return { claimColumns: false, errorColumns: false, identityColumns: false };
  }
  try {
    const rows = await query(
      `SELECT COLUMN_NAME AS name
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'delhivery_notification_outbox'`
    );
    const names = new Set((Array.isArray(rows) ? rows : []).map((row) => clean(row.name || row.COLUMN_NAME || row.column_name)));
    return {
      claimColumns: names.has("claim_owner") && names.has("claim_expires_at"),
      errorColumns: names.has("last_error_code") && names.has("last_error_detail"),
      identityColumns: names.has("awb_number") || names.has("order_number"),
      attemptAtColumn: names.has("last_attempt_at"),
      providerAcceptedColumn: names.has("provider_accepted_at"),
    };
  } catch {
    return { claimColumns: false, errorColumns: false, identityColumns: false };
  }
}

export function createNotificationOutboxRepository(query, options = {}) {
  if (typeof query !== "function") {
    throw Object.assign(new Error("Notification outbox requires an injected query function."), {
      code: "NOTIFICATION_QUERY_REQUIRED",
    });
  }

  let schemaPromise = options.schema
    ? Promise.resolve(options.schema)
    : null;

  async function schema() {
    if (!schemaPromise) schemaPromise = detectNotificationOutboxSchema(query);
    return schemaPromise;
  }

  return {
    async getSchema() {
      return schema();
    },

    async list({ channel = "", status = "", q = "", limit = 50 } = {}) {
      const capped = Math.max(1, Math.min(Number(limit) || 50, 100));
      const channelFilter = clean(channel).toLowerCase();
      const statusFilter = clean(status).toLowerCase();
      const needle = clean(q);
      const like = needle ? `%${needle}%` : "";
      const meta = await schema();
      let rows;
      if (meta.identityColumns || meta.errorColumns) {
        rows = await query(NOTIFICATION_OUTBOX_SQL.listExtended, [
          channelFilter, channelFilter,
          statusFilter, statusFilter,
          needle, needle, needle, needle, like,
          capped,
        ]);
      } else {
        rows = await query(NOTIFICATION_OUTBOX_SQL.listBase, [
          channelFilter, channelFilter,
          statusFilter, statusFilter,
          needle, needle, like,
          capped,
        ]);
      }
      return (Array.isArray(rows) ? rows : []).map((row) => ({
        ...row,
        awb: row.awbNumber || row.awb || "",
        orderNumber: row.orderNumber || row.order_number || "",
        providerAcceptance: row.deliveryStatus === "sent"
          ? "accepted_by_provider"
          : (row.providerAcceptedAt ? "accepted_by_provider" : "not_accepted"),
        deliveryConfirmed: false,
        lastAttemptAtIstHint: row.lastAttemptAt || row.updatedAt || row.createdAt || null,
        failureReason: sanitizeFailureReason(row.lastErrorDetail || row.failureReason || ""),
      }));
    },

    /**
     * Atomically claim a bounded pending batch for one worker owner.
     * Recovers expired pre-dispatch claims only. Rows with uncertain
     * provider acceptance (provider_accepted_at set) are quarantined to
     * reconciliation_required instead of automatic resend.
     */
    async claimPendingBatch({
      owner,
      limit = NOTIFICATION_OUTBOX_BATCH_DEFAULT,
      nowMs = Date.now(),
      ttlMs = NOTIFICATION_CLAIM_TTL_MS,
    } = {}) {
      const meta = await schema();
      if (!meta.claimColumns) {
        return {
          ok: false,
          code: "NOTIFICATION_CLAIM_SCHEMA_REQUIRED",
          rows: [],
          claimed: 0,
        };
      }
      const claimOwner = clean(owner);
      if (!claimOwner) {
        return { ok: false, code: "NOTIFICATION_CLAIM_OWNER_REQUIRED", rows: [], claimed: 0 };
      }
      const capped = Math.max(1, Math.min(Number(limit) || NOTIFICATION_OUTBOX_BATCH_DEFAULT, NOTIFICATION_OUTBOX_BATCH_DEFAULT));
      const nowSql = sqlTimestamp(nowMs);
      const expiresSql = sqlTimestamp(nowMs + Math.max(30_000, Number(ttlMs) || NOTIFICATION_CLAIM_TTL_MS));

      // Crash after provider accept (or after in-flight stamp) must not auto-resend.
      const uncertainPredicate = [
        meta.providerAcceptedColumn ? "provider_accepted_at IS NOT NULL" : null,
        meta.errorColumns ? `last_error_code = '${NOTIFICATION_DISPATCH_IN_FLIGHT}'` : null,
      ].filter(Boolean).join(" OR ");
      if (uncertainPredicate) {
        await query(
          `UPDATE delhivery_notification_outbox
              SET delivery_status = 'reconciliation_required',
                  last_error_code = 'NOTIFICATION_AMBIGUOUS',
                  last_error_detail = ?,
                  last_attempt_at = ?,
                  claim_owner = NULL,
                  claim_expires_at = NULL,
                  updated_at = CURRENT_TIMESTAMP
            WHERE delivery_status = 'pending'
              AND (${uncertainPredicate})
              AND (
                claim_owner IS NULL
                OR claim_owner = ''
                OR claim_expires_at IS NULL
                OR claim_expires_at <= ?
              )`,
          [
            sanitizeFailureReason("Expired claim after uncertain provider acceptance"),
            nowSql,
            nowSql,
          ]
        );
      }

      const acceptedGuard = [
        meta.providerAcceptedColumn ? "AND provider_accepted_at IS NULL" : "",
        meta.errorColumns ? `AND (last_error_code IS NULL OR last_error_code <> '${NOTIFICATION_DISPATCH_IN_FLIGHT}')` : "",
      ].join(" ");
      await query(
        `UPDATE delhivery_notification_outbox AS o
            INNER JOIN (
              SELECT id
                FROM delhivery_notification_outbox
               WHERE delivery_status = 'pending'
                 AND attempt_count < ?
                 AND (
                   claim_owner IS NULL
                   OR claim_owner = ''
                   OR claim_expires_at IS NULL
                   OR claim_expires_at <= ?
                 )
                 ${acceptedGuard}
               ORDER BY id ASC
               LIMIT ?
            ) AS due ON due.id = o.id
           SET o.claim_owner = ?,
               o.claim_expires_at = ?,
               o.last_attempt_at = ?`,
        [NOTIFICATION_OUTBOX_MAX_ATTEMPTS, nowSql, capped, claimOwner, expiresSql, nowSql]
      );

      const claimed = await query(
        `SELECT id, event_reference, order_id, shipment_id, event_type, channel,
                template_reference, delivery_status, attempt_count,
                claim_owner, claim_expires_at
           FROM delhivery_notification_outbox
          WHERE delivery_status = 'pending'
            AND claim_owner = ?
            AND claim_expires_at = ?
          ORDER BY id ASC
          LIMIT ?`,
        [claimOwner, expiresSql, capped]
      );

      return {
        ok: true,
        code: "",
        claimed: Array.isArray(claimed) ? claimed.length : 0,
        rows: Array.isArray(claimed) ? claimed : [],
        owner: claimOwner,
        expiresAt: expiresSql,
      };
    },

    /**
     * Stamp dispatch in-flight under the active claim BEFORE the provider call.
     * If the process crashes after provider acceptance, reclaim quarantines
     * this row to reconciliation_required instead of automatic resend.
     */
    async markDispatchInFlight({ id, claimOwner = "", nowMs = Date.now() } = {}) {
      const meta = await schema();
      const owner = clean(claimOwner);
      if (!meta.claimColumns || !meta.errorColumns || !owner) {
        return { ok: false, code: "NOTIFICATION_CLAIM_SCHEMA_REQUIRED", stamped: false };
      }
      const result = await query(
        `UPDATE delhivery_notification_outbox
            SET last_error_code = ?,
                last_error_detail = ?,
                last_attempt_at = ?,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND delivery_status = 'pending'
            AND claim_owner = ?`,
        [
          NOTIFICATION_DISPATCH_IN_FLIGHT,
          sanitizeFailureReason("Provider dispatch started; awaiting acknowledgement"),
          sqlTimestamp(nowMs),
          Number(id),
          owner,
        ]
      );
      const affected = Number(result?.affectedRows || 0);
      if (affected < 1) {
        return {
          ok: false,
          code: "NOTIFICATION_CLAIM_LOST",
          stamped: false,
          ambiguous: true,
        };
      }
      return { ok: true, stamped: true, code: "" };
    },

    async loadPending({ limit = NOTIFICATION_OUTBOX_BATCH_DEFAULT, owner, nowMs, ttlMs } = {}) {
      if (owner) {
        const claimed = await this.claimPendingBatch({ owner, limit, nowMs, ttlMs });
        if (!claimed.ok) {
          const error = Object.assign(new Error(claimed.code), { code: claimed.code });
          throw error;
        }
        return claimed.rows;
      }
      // Legacy non-claim path retained for isolated unit tests only.
      const capped = Math.max(1, Math.min(Number(limit) || NOTIFICATION_OUTBOX_BATCH_DEFAULT, NOTIFICATION_OUTBOX_BATCH_DEFAULT));
      const rows = await query(
        `SELECT id, event_reference, order_id, shipment_id, event_type, channel,
                template_reference, delivery_status, attempt_count
           FROM delhivery_notification_outbox
          WHERE delivery_status = 'pending'
            AND attempt_count < ?
          ORDER BY id ASC
          LIMIT ?`,
        [NOTIFICATION_OUTBOX_MAX_ATTEMPTS, capped]
      );
      return Array.isArray(rows) ? rows : [];
    },

    async markDelivery({
      id,
      deliveryStatus,
      attemptCount,
      errorCode = "",
      errorDetail = "",
      claimOwner = "",
      providerAccepted = false,
    } = {}) {
      const meta = await schema();
      const status = clean(deliveryStatus) || "pending";
      const attempts = Number(attemptCount) || 0;
      const detail = sanitizeFailureReason(errorDetail);
      const code = clean(errorCode);
      const owner = clean(claimOwner);

      if (meta.claimColumns && owner) {
        // Claim-guarded write: lost/expired claim cannot overwrite another worker's row.
        const result = await query(
          `UPDATE delhivery_notification_outbox
              SET delivery_status = ?,
                  attempt_count = ?,
                  last_error_code = ?,
                  last_error_detail = ?,
                  last_attempt_at = CURRENT_TIMESTAMP,
                  provider_accepted_at = IF(?, CURRENT_TIMESTAMP, provider_accepted_at),
                  claim_owner = IF(? IN ('sent', 'failed', 'blocked', 'reconciliation_required'), NULL, claim_owner),
                  claim_expires_at = IF(? IN ('sent', 'failed', 'blocked', 'reconciliation_required'), NULL, claim_expires_at),
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND claim_owner = ?`,
          [status, attempts, code || null, detail || null, providerAccepted ? 1 : 0, status, status, Number(id), owner]
        );
        const affected = Number(result?.affectedRows || 0);
        if (affected < 1) {
          // Successful provider accept + lost claim: quarantine, do not leave pending for resend.
          if (status === "sent" || providerAccepted === true) {
            const acceptedStamp = meta.providerAcceptedColumn
              ? "provider_accepted_at = COALESCE(provider_accepted_at, CURRENT_TIMESTAMP),"
              : "";
            await query(
              `UPDATE delhivery_notification_outbox
                  SET delivery_status = 'reconciliation_required',
                      attempt_count = ?,
                      last_error_code = 'NOTIFICATION_CLAIM_LOST',
                      last_error_detail = ?,
                      last_attempt_at = CURRENT_TIMESTAMP,
                      ${acceptedStamp}
                      claim_owner = NULL,
                      claim_expires_at = NULL,
                      updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND delivery_status = 'pending'`,
              [
                attempts,
                sanitizeFailureReason(detail || "Claim lost after uncertain provider acceptance"),
                Number(id),
              ]
            );
            return {
              ok: false,
              code: "NOTIFICATION_CLAIM_LOST",
              id: Number(id),
              deliveryStatus: "reconciliation_required",
              attemptCount: attempts,
              reversesBooking: false,
              changesOrder: false,
              ambiguous: true,
            };
          }
          return {
            ok: false,
            code: "NOTIFICATION_CLAIM_LOST",
            id: Number(id),
            deliveryStatus: status,
            attemptCount: attempts,
            reversesBooking: false,
            changesOrder: false,
            ambiguous: true,
          };
        }
      } else if (meta.errorColumns) {
        await query(
          `UPDATE delhivery_notification_outbox
              SET delivery_status = ?,
                  attempt_count = ?,
                  last_error_code = ?,
                  last_error_detail = ?,
                  last_attempt_at = CURRENT_TIMESTAMP,
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
          [status, attempts, code || null, detail || null, Number(id)]
        );
      } else {
        await query(
          `UPDATE delhivery_notification_outbox
              SET delivery_status = ?,
                  attempt_count = ?,
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
          [status, attempts, Number(id)]
        );
      }

      return {
        ok: true,
        id: Number(id),
        deliveryStatus: status,
        attemptCount: attempts,
        errorCode: code,
        errorDetail: detail,
        reversesBooking: false,
        changesOrder: false,
      };
    },

    async loadById(id) {
      const rows = await query(NOTIFICATION_OUTBOX_SQL.loadById, [Number(id)]);
      return Array.isArray(rows) ? rows[0] || null : null;
    },

    async authorizeManualRetry(id, { adminAuthorized = false, forceQuotaRetry = false } = {}) {
      if (adminAuthorized !== true) {
        return { ok: false, code: "NOTIFICATION_RETRY_UNAUTHORIZED", retried: false };
      }
      const row = await this.loadById(id);
      if (!row) return { ok: false, code: "NOTIFICATION_NOT_FOUND", retried: false };
      const status = clean(row.deliveryStatus).toLowerCase();
      if (!["failed", "blocked", "reconciliation_required"].includes(status)) {
        return { ok: false, code: "NOTIFICATION_RETRY_NOT_ALLOWED", retried: false, status };
      }
      if (status === "blocked" && forceQuotaRetry !== true) {
        return {
          ok: false,
          code: "NOTIFICATION_RETRY_BLOCKED_QUOTA",
          retried: false,
          accountActionRequired: "Restore MailerCloud sending capacity before retry.",
        };
      }
      if (status === "reconciliation_required" && forceQuotaRetry !== true) {
        return {
          ok: false,
          code: "NOTIFICATION_RETRY_AMBIGUOUS",
          retried: false,
          accountActionRequired: "Reconcile ambiguous provider acceptance before retry to avoid duplicate customer sends.",
        };
      }
      const meta = await schema();
      const result = await query(
        meta.claimColumns ? NOTIFICATION_OUTBOX_SQL.resetForRetry : NOTIFICATION_OUTBOX_SQL.resetForRetryBase,
        [Number(id)]
      );
      return {
        ok: true,
        retried: true,
        code: "",
        affectedRows: Number(result?.affectedRows || 0),
        sent: false,
        // Retry only re-queues; channel gates still block dispatch.
        channelGatesStillApply: true,
      };
    },
  };
}

let workerTickInFlight = false;

/**
 * Production worker tick. Disabled unless worker + legacy dispatch gates open.
 * Requires durable claim columns for multi-process safety.
 * In-process overlap lock is supplemental only.
 */
export async function runNotificationOutboxWorkerTick(deps = {}) {
  const env = deps.env || process.env;
  const isolated = deps.isolatedFakeLifecycle === ISOLATED_FAKE_LIFECYCLE;
  const authorized = isolated
    ? deps.workerEnabledOverride === true
    : isNotificationWorkerEnabled(env);

  if (!authorized) {
    return {
      ran: false,
      sent: 0,
      failed: 0,
      reason: "disabled",
      reversesBooking: false,
      changesOrder: false,
    };
  }
  if (workerTickInFlight && deps.allowOverlap !== true) {
    return {
      ran: false,
      sent: 0,
      failed: 0,
      reason: "overlap",
      reversesBooking: false,
      changesOrder: false,
    };
  }

  workerTickInFlight = true;
  try {
    const repository = deps.repository
      || (typeof deps.query === "function" ? createNotificationOutboxRepository(deps.query) : null);
    if (!repository) {
      return {
        ran: false,
        sent: 0,
        failed: 0,
        reason: "repository_required",
        reversesBooking: false,
      };
    }

    const owner = clean(deps.claimOwner) || `pid-${process.pid}`;
    const requireDurableClaim = isolated
      ? deps.requireDurableClaim === true
      : deps.requireDurableClaim !== false;

    let loadPending = async () => {
      const pending = await repository.loadPending({
        limit: deps.limit,
        owner: requireDurableClaim ? owner : undefined,
        nowMs: deps.nowMs || Date.now(),
        ttlMs: deps.ttlMs,
      });
      if (typeof deps.hydrateRows === "function") {
        return deps.hydrateRows(pending);
      }
      if (typeof deps.query === "function") {
        return hydrateNotificationDispatchRows(pending, { query: deps.query });
      }
      return pending;
    };

    if (requireDurableClaim && typeof repository.getSchema === "function") {
      const meta = await repository.getSchema();
      if (!meta.claimColumns) {
        return {
          ran: false,
          sent: 0,
          failed: 0,
          reason: "claim_schema_required",
          code: "NOTIFICATION_CLAIM_SCHEMA_REQUIRED",
          reversesBooking: false,
          changesOrder: false,
        };
      }
    }

    const adapters = deps.adapters || createShipmentNotificationAdapters({
      env,
      sendTransactionalEmail: deps.sendTransactionalEmail,
      sendNimbusSms: deps.sendNimbusSms,
      fetchImpl: deps.fetchImpl,
      smsTemplateId: deps.smsTemplateId,
      requireCustomerConsent: deps.requireCustomerConsent !== false,
    });

    const sendEmail = async (row) => {
      if (!isNotificationEmailEnabled(env) && !(isolated && deps.channelOverride === true)) {
        return { skipped: true, reason: "Email channel gate is closed" };
      }
      try {
        return await adapters.sendEmail(row);
      } catch (error) {
        const classified = classifyMailerCloudError(error);
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          code: classified.errorCode,
          retryable: classified.retryable,
          accountActionRequired: classified.accountActionRequired,
        });
      }
    };

    const sendSms = async (row) => {
      if (!isNotificationSmsEnabled(env) && !(isolated && deps.channelOverride === true)) {
        return { skipped: true, reason: "SMS channel gate is closed" };
      }
      try {
        return await adapters.sendSms(row);
      } catch (error) {
        const classified = classifyNimbusError(error);
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          code: classified.errorCode,
          retryable: classified.retryable,
        });
      }
    };

    const result = await dispatchPendingShipmentNotifications({
      isolatedFakeLifecycle: isolated ? ISOLATED_FAKE_LIFECYCLE : undefined,
      dispatchEnabledOverride: true,
      limit: deps.limit || NOTIFICATION_OUTBOX_BATCH_DEFAULT,
      loadPending,
      beginDispatch: requireDurableClaim
        ? async (row) => repository.markDispatchInFlight({
          id: row.id,
          claimOwner: owner,
          nowMs: deps.nowMs || Date.now(),
        })
        : undefined,
      markDelivery: async (payload) => {
        const attempts = Number(payload.attemptCount || 0);
        let status = payload.deliveryStatus;
        if (payload.errorCode === "MAILERCLOUD_QUOTA_EXCEEDED"
          || payload.errorCode === "NOTIFICATION_CONSENT_REQUIRED"
          || payload.errorCode === "NOTIFICATION_SMS_TEMPLATE_REQUIRED"
          || payload.errorCode === "NOTIFICATION_WHATSAPP_DISABLED"
          || payload.errorCode === "NOTIFICATION_WHATSAPP_PROVIDER_UNVERIFIED") {
          status = "blocked";
        } else if (payload.errorCode === "NOTIFICATION_AMBIGUOUS" || payload.errorCode === "NOTIFICATION_CLAIM_LOST") {
          status = "reconciliation_required";
        }
        const marked = await repository.markDelivery({
          ...payload,
          deliveryStatus: status,
          attemptCount: attempts,
          claimOwner: requireDurableClaim ? owner : "",
          providerAccepted: payload.deliveryStatus === "sent",
          errorDetail: payload.errorDetail || payload.errorCode || "",
        });
        if (marked.ok === false && marked.ambiguous) {
          return {
            ...marked,
            deliveryStatus: "reconciliation_required",
          };
        }
        return marked;
      },
      sendEmail,
      sendSms,
    });

    return {
      ...result,
      claimOwner: owner,
      durableClaim: requireDurableClaim === true,
      legacyDispatchEnabled: DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true,
      whatsappEnabled: isNotificationWhatsappEnabled(env),
    };
  } finally {
    workerTickInFlight = false;
  }
}

export function notificationWorkerTickInFlight() {
  return workerTickInFlight === true;
}

export function resetNotificationWorkerTickForTests() {
  workerTickInFlight = false;
}

export { sanitizeFailureReason };
