/**
 * STEP 29-F55 / F61 — Guarded admin pickup request flow.
 * Pickup source stays execution-gated; validation is reusable for future eligible shipments.
 * Never marks a shipment picked up or dispatched from a request alone.
 * Ambiguous provider responses persist as reconciliation_required without retries.
 */

import {
  DELHIVERY_PICKUP_CONTRACT,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_AUTHORIZED_PICKUP_DATE,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
  DELHIVERY_PICKUP_CLAIM_SCOPE_COLUMN,
  DELHIVERY_PICKUP_CLAIM_SCOPE_INDEX,
  DELHIVERY_PICKUP_LEGACY_LOCATION_INDEX,
  ISOLATED_FAKE_PICKUP,
  assertControlledPickupActivationScope,
  assertPickupFacilityDateClaimScope,
  buildPickupRequest,
  classifyPickupResponse,
  createPickupRequest,
  isPickupExecutionEnabled,
  normalizePickupClaimDate,
  prepareLocalPickupRequest,
} from "./delhivery-pickup.js";
import { sanitizeProviderDetail } from "./delhivery-client.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "./delhivery-serviceability.js";

function clean(value) {
  return String(value ?? "").trim();
}

function moneyCount(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : 0;
}

function isDuplicateKeyError(error) {
  const code = clean(error?.code);
  return code === "ER_DUP_ENTRY" || code === "PICKUP_DUPLICATE" || /Duplicate/i.test(clean(error?.message));
}

export function registeredPickupFacilityMatches(location) {
  return clean(location) === clean(REGISTERED_DELHIVERY_PICKUP_FACILITY);
}

/**
 * One-pass production pickup dependency composition audit surface.
 * Tests must exercise this builder with fake query/transport rather than ad-hoc deps.
 */
export function buildProductionPickupRequestDeps({
  env = process.env,
  query,
  runTransaction,
  providerTransport,
  readConfig,
  pickupExecutionEnabled = isPickupExecutionEnabled(env),
  isolatedFakePickup,
  now = () => Date.now(),
} = {}) {
  return {
    env,
    query,
    runTransaction,
    providerTransport,
    readConfig,
    pickupExecutionEnabled: pickupExecutionEnabled === true,
    isolatedFakePickup,
    now,
    contract: DELHIVERY_PICKUP_CONTRACT,
  };
}

async function inspectPickupClaimScopeSchema(query) {
  if (typeof query !== "function") {
    return {
      ready: false,
      code: "PICKUP_ACTIVE_CLAIM_MIGRATION_REQUIRED",
      message: "Pickup claim-scope schema cannot be verified.",
    };
  }
  try {
    const columns = await query(
      `SELECT COLUMN_NAME AS columnName
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'delhivery_pickup_requests'
          AND COLUMN_NAME = ?`,
      [DELHIVERY_PICKUP_CLAIM_SCOPE_COLUMN]
    );
    const indexes = await query(
      `SELECT INDEX_NAME AS indexName
         FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'delhivery_pickup_requests'
          AND INDEX_NAME IN (?, ?)`,
      [DELHIVERY_PICKUP_CLAIM_SCOPE_INDEX, DELHIVERY_PICKUP_LEGACY_LOCATION_INDEX]
    );
    const columnReady = Array.isArray(columns) && columns.some((row) => clean(row.columnName || row.COLUMN_NAME) === DELHIVERY_PICKUP_CLAIM_SCOPE_COLUMN);
    const indexNames = new Set((Array.isArray(indexes) ? indexes : []).map((row) => clean(row.indexName || row.INDEX_NAME)));
    const newIndexReady = indexNames.has(DELHIVERY_PICKUP_CLAIM_SCOPE_INDEX);
    const legacyIndexPresent = indexNames.has(DELHIVERY_PICKUP_LEGACY_LOCATION_INDEX);
    if (!columnReady || !newIndexReady || legacyIndexPresent) {
      return {
        ready: false,
        code: "PICKUP_ACTIVE_CLAIM_MIGRATION_REQUIRED",
        message: "Pickup claims require the reviewed facility + IST date uniqueness migration before a new request can be stored.",
      };
    }
    return { ready: true, code: "", message: "" };
  } catch (_error) {
    return {
      ready: false,
      code: "PICKUP_ACTIVE_CLAIM_MIGRATION_REQUIRED",
      message: "Pickup claim-scope schema cannot be verified.",
    };
  }
}

async function loadActivePickupForFacilityDate(query, pickupLocation, pickupDate) {
  if (typeof query !== "function") return null;
  const rows = await query(
    `SELECT id, request_reference AS requestReference, request_status AS requestStatus,
            provider_reference AS providerReference, pickup_location AS pickupLocation,
            pickup_date AS pickupDate
       FROM delhivery_pickup_requests
      WHERE pickup_location = ?
        AND pickup_date = ?
        AND request_status IN ('requested', 'reconciliation_required')
      LIMIT 1`,
    [clean(pickupLocation), normalizePickupClaimDate(pickupDate)]
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function loadSavedManifest(query, manifestReference) {
  if (typeof query !== "function" || !clean(manifestReference)) return null;
  const rows = await query(
    `SELECT id, manifest_reference AS manifestReference
       FROM delhivery_manifests
      WHERE manifest_reference = ?
      LIMIT 1`,
    [clean(manifestReference)]
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function loadBookedShipments(query, ids = []) {
  if (typeof query !== "function" || !ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  return query(
    `SELECT id, order_id AS orderId, order_number AS orderNumber, awb_number AS awbNumber,
            booking_status AS bookingStatus, pickup_location AS pickupLocation,
            parcel_reference AS parcelReference
       FROM delhivery_shipments
      WHERE id IN (${placeholders})
        AND booking_status <> 'packing_saved'`,
    ids
  );
}

/**
 * Guarded pickup request. Requires shipping authorization at the route layer.
 * Fake-only tests may inject ISOLATED_FAKE_PICKUP + transport.
 */
export async function runAdminDelhiveryPickup(request = {}, deps = {}) {
  const counters = { providerDispatchCalls: 0, persistCalls: 0 };
  const admin = request.admin || {};
  if (!(Number(admin.id) > 0)) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: "ADMIN_UNAUTHORIZED",
        message: "Shipping administrator authorization is required.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  const body = request.body || {};
  const config = typeof deps.readConfig === "function" ? deps.readConfig() : {};
  const pickupLocation = clean(body.pickupLocation || config.pickupLocation);
  const pickupDate = clean(body.pickupDate);
  const pickupTime = clean(body.pickupTime);
  const manifestReference = clean(body.manifestReference);
  const ids = Array.isArray(body.shipmentIds)
    ? body.shipmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];

  if (!registeredPickupFacilityMatches(pickupLocation)) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        code: "PICKUP_FACILITY_MISMATCH",
        message: "Pickup location must match the registered Delhivery facility.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  if (!manifestReference) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        code: "MANIFEST_REQUIRED",
        message: "A saved internal manifest reference is required before pickup.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  // Reject malformed request fields before DB/provider work; shipment eligibility is verified after loading rows.
  const earlyScope = assertControlledPickupActivationScope({
    manifestReference,
    pickupDate,
    pickupTime,
    shipmentIds: ids,
    shipments: [],
  });
  if (!earlyScope.ok) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: earlyScope.code,
        message: earlyScope.message,
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
        activated: DELHIVERY_PICKUP_EXECUTION_ENABLED === true,
      },
      counters,
    };
  }

  const manifest = await loadSavedManifest(deps.query, manifestReference);
  if (!manifest) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        code: "MANIFEST_NOT_FOUND",
        message: "The internal manifest must be saved before pickup submission.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  const shipments = await loadBookedShipments(deps.query, ids);
  if (!shipments.length || shipments.length !== ids.length) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        code: "SHIPMENT_SELECTION_INVALID",
        message: "Selected booked shipments with real AWBs are required.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  for (const shipment of shipments) {
    if (clean(shipment.bookingStatus) !== "booked" || !clean(shipment.awbNumber) || String(shipment.awbNumber).startsWith("MOCK-")) {
      return {
        httpStatus: 422,
        body: {
          ok: false,
          code: "PICKUP_INELIGIBLE",
          message: "Pickup requires a booked shipment with a persisted real AWB.",
          providerRequest: false,
          pickedUp: false,
          changesOrder: false,
        },
        counters,
      };
    }
  }

  const scope = assertControlledPickupActivationScope({
    manifestReference,
    pickupDate,
    pickupTime,
    shipmentIds: ids,
    shipments,
  });
  if (!scope.ok) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: scope.code,
        message: scope.message,
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
        activated: DELHIVERY_PICKUP_EXECUTION_ENABLED === true,
      },
      counters,
    };
  }

  if (pickupDate === DELHIVERY_AUTHORIZED_PICKUP_DATE) {
    return {
      httpStatus: 409,
      body: {
        ok: false,
        code: "PICKUP_HISTORICAL_HOLD",
        message: "Order 108 and pickup request PU-1797419946890-1 remain on HOLD for this facility and IST date. Do not retry, release, rebook, cancel, or reconcile that claim.",
        providerRequest: false,
        pickedUp: false,
        dispatched: false,
        changesOrder: false,
        existingRequestReference: DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
      },
      counters,
    };
  }

  let payload;
  try {
    payload = buildPickupRequest({
      pickupLocation,
      pickupDate,
      pickupTime,
      expectedPackageCount: shipments.length,
      shipments: shipments.map((row) => ({
        ...row,
        bookingStatus: row.bookingStatus,
        awbNumber: row.awbNumber,
        pickupLocation: row.pickupLocation || pickupLocation,
      })),
      activeRequest: false,
    });
  } catch (error) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        code: clean(error?.code) || "PICKUP_VALIDATION_FAILED",
        message: clean(error?.message) || "Pickup request validation failed.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  const executionAuthorized = deps.pickupExecutionEnabled === true
    || deps.isolatedFakePickup === ISOLATED_FAKE_PICKUP;
  if (!executionAuthorized) {
    const prepared = prepareLocalPickupRequest({
      pickupLocation,
      pickupDate,
      pickupTime,
      expectedPackageCount: shipments.length,
      shipments,
      activeRequest: false,
    }, { env: deps.env });
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: "PICKUP_EXECUTION_DISABLED",
        message: "Pickup execution remains disabled pending separate owner approval.",
        payload: prepared.payload,
        providerRequest: false,
        submitted: false,
        pickedUp: false,
        changesOrder: false,
        contract: DELHIVERY_PICKUP_CONTRACT,
      },
      counters,
    };
  }

  if (typeof deps.runTransaction !== "function") {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        code: "RESERVATION_REPOSITORY_REQUIRED",
        message: "A trusted transaction repository is required for pickup persistence.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  const claimScope = assertPickupFacilityDateClaimScope({ pickupLocation, pickupDate });
  if (!claimScope.ok) {
    return {
      httpStatus: 422,
      body: {
        ok: false,
        code: claimScope.code,
        message: claimScope.message,
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }

  // Durable claim BEFORE provider dispatch. Uses facility + IST pickup-date
  // uniqueness (requested/reconciliation_required) so concurrent callers cannot
  // both submit the same warehouse/day window. Pickup time is not the claim key.
  const requestReference = `PU-${Date.now()}-${moneyCount(admin.id)}`;
  let claim;
  try {
    claim = await deps.runTransaction(async (query) => {
      counters.persistCalls += 1;
      const schema = await inspectPickupClaimScopeSchema(query);
      if (!schema.ready) {
        const error = new Error(schema.message);
        error.code = schema.code;
        throw error;
      }
      const duplicate = await loadActivePickupForFacilityDate(query, pickupLocation, pickupDate);
      if (duplicate) {
        const error = new Error("An open pickup request must be resolved first.");
        error.code = "PICKUP_DUPLICATE";
        if (clean(duplicate.requestReference) === DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE) {
          error.message = "Order 108 and pickup request PU-1797419946890-1 remain on HOLD for this facility and IST date. Do not retry, release, rebook, cancel, or reconcile that claim.";
          error.code = "PICKUP_HISTORICAL_HOLD";
        }
        error.existingRequestReference = duplicate.requestReference || null;
        throw error;
      }
      const inserted = await query(
        `INSERT INTO delhivery_pickup_requests
          (request_reference, pickup_location, pickup_date, pickup_time, expected_package_count,
           manifest_reference, provider_reference, request_status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          requestReference,
          pickupLocation,
          pickupDate,
          pickupTime,
          shipments.length,
          manifestReference,
          null,
          "reconciliation_required",
          Number(admin.id),
        ]
      );
      const pickupRequestId = Number(inserted?.insertId);
      if (!Number.isInteger(pickupRequestId) || pickupRequestId <= 0) {
        const error = new Error("Pickup request claim persistence failed.");
        error.code = "PICKUP_PERSIST_FAILED";
        throw error;
      }
      for (const shipment of shipments) {
        await query(
          "INSERT INTO delhivery_pickup_shipments (pickup_request_id, shipment_id) VALUES (?, ?)",
          [pickupRequestId, Number(shipment.id)]
        );
      }
      await query(
        "INSERT INTO delhivery_pickup_attempts (pickup_request_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)",
        [pickupRequestId, "dispatch_pending", "", Number(admin.id)]
      );
      return { pickupRequestId, requestReference };
    });
  } catch (error) {
    return {
      httpStatus: isDuplicateKeyError(error)
        || ["PICKUP_DUPLICATE", "PICKUP_ACTIVE_CLAIM_MIGRATION_REQUIRED", "PICKUP_HISTORICAL_HOLD"].includes(clean(error?.code))
        ? 409
        : 500,
      body: {
        ok: false,
        code: clean(error?.code) === "PICKUP_PERSIST_FAILED" ? "PICKUP_PERSIST_FAILED" : (clean(error?.code) || "PICKUP_DUPLICATE"),
        message: clean(error?.message) || "An open pickup request must be resolved first.",
        providerRequest: false,
        pickedUp: false,
        dispatched: false,
        changesOrder: false,
        existingRequestReference: error?.existingRequestReference || null,
      },
      counters,
    };
  }

  const created = await createPickupRequest({
    pickupLocation,
    pickupDate,
    pickupTime,
    expectedPackageCount: shipments.length,
    shipments: shipments.map((row) => ({
      ...row,
      bookingStatus: row.bookingStatus,
      awbNumber: row.awbNumber,
      pickupLocation: row.pickupLocation || pickupLocation,
    })),
    activeRequest: false,
  }, {
    env: deps.env,
    fetchImpl: deps.providerTransport,
    isolatedFakePickup: deps.isolatedFakePickup,
  });

  if (created.providerRequest === true) counters.providerDispatchCalls += 1;

  if (created.outcome === "duplicate") {
    try {
      await deps.runTransaction(async (query) => {
        await query(
          `UPDATE delhivery_pickup_requests
              SET request_status = 'failed', provider_reference = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND request_status = 'reconciliation_required' AND (provider_reference IS NULL OR provider_reference = '')`,
          [claim.pickupRequestId]
        );
        await query(
          "INSERT INTO delhivery_pickup_attempts (pickup_request_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)",
          [claim.pickupRequestId, "failed", "PICKUP_DUPLICATE", Number(admin.id)]
        );
      });
    } catch (_duplicatePersistError) {
      // Duplicate is already definitive; operator reconciles the open facility claim.
    }
    return {
      httpStatus: 409,
      body: {
        ok: false,
        code: "PICKUP_DUPLICATE",
        message: "A pickup request already exists for this facility and date.",
        pickupRequestId: claim.pickupRequestId,
        requestReference: claim.requestReference,
        providerReference: null,
        existingPickupId: created.existingPickupId || "",
        requestStatus: "failed",
        providerRequest: created.providerRequest === true,
        submitted: created.providerRequest === true,
        retried: false,
        pickedUp: false,
        dispatched: false,
        changesOrder: false,
        created: false,
        contract: DELHIVERY_PICKUP_CONTRACT,
        closeGateAfterAttempt: true,
      },
      counters,
    };
  }

  if (created.outcome === "not_sent") {
    try {
      await deps.runTransaction(async (query) => {
        await query(
          `UPDATE delhivery_pickup_requests
              SET request_status = 'failed', provider_reference = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND request_status = 'reconciliation_required' AND (provider_reference IS NULL OR provider_reference = '')`,
          [claim.pickupRequestId]
        );
        await query(
          "INSERT INTO delhivery_pickup_attempts (pickup_request_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)",
          [claim.pickupRequestId, "not_sent", created.errorCode || "PICKUP_NOT_SENT", Number(admin.id)]
        );
      });
    } catch (_releaseError) {
      // Claim release best-effort; operator closes the gate and reconciles manually.
    }
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: created.errorCode || "PICKUP_NOT_SENT",
        message: "Pickup was not submitted to the provider.",
        providerRequest: false,
        pickedUp: false,
        dispatched: false,
        changesOrder: false,
        retried: false,
        contract: DELHIVERY_PICKUP_CONTRACT,
        closeGateAfterAttempt: true,
      },
      counters,
    };
  }

  // Persist provider pickup_id only after confirmed acceptance. Ambiguous stays empty.
  const confirmedProviderReference = created.outcome === "requested" && clean(created.providerReference)
    ? clean(created.providerReference)
    : null;
  const requestStatus = confirmedProviderReference ? "requested" : "reconciliation_required";

  try {
    const persisted = await deps.runTransaction(async (query) => {
      counters.persistCalls += 1;
      const updated = await query(
        `UPDATE delhivery_pickup_requests
            SET request_status = ?, provider_reference = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND request_status = 'reconciliation_required'
            AND (provider_reference IS NULL OR provider_reference = '')`,
        [requestStatus, confirmedProviderReference, claim.pickupRequestId]
      );
      const affected = Number(updated?.affectedRows ?? updated?.affected_rows ?? 0);
      if (affected !== 1) {
        const error = new Error("Pickup claim finalization affected an unexpected number of rows.");
        error.code = "PICKUP_PERSIST_FAILED";
        throw error;
      }
      await query(
        "INSERT INTO delhivery_pickup_attempts (pickup_request_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)",
        [claim.pickupRequestId, requestStatus, created.errorCode || "", Number(admin.id)]
      );
      return {
        pickupRequestId: claim.pickupRequestId,
        requestReference: claim.requestReference,
        requestStatus,
      };
    });

    const safeProviderDetail = sanitizeProviderDetail(created.providerDetail, [], 240);

    if (requestStatus !== "requested") {
      // Sanitized operator diagnostic only — no tokens, phones, or full provider payloads.
      console.warn(
        JSON.stringify({
          event: "delhivery_pickup_reconciliation",
          pickupRequestId: persisted.pickupRequestId,
          requestReference: persisted.requestReference,
          errorCode: created.errorCode || "PICKUP_RESPONSE_AMBIGUOUS",
          httpStatus: Number(created.httpStatus) || 0,
          providerDetail: safeProviderDetail,
          retried: false,
        })
      );
    }

    return {
      httpStatus: requestStatus === "requested" ? 201 : 409,
      body: {
        ok: requestStatus === "requested",
        code: requestStatus === "requested" ? "" : (created.errorCode || "PICKUP_RESPONSE_AMBIGUOUS"),
        pickupRequestId: persisted.pickupRequestId,
        requestReference: persisted.requestReference,
        providerReference: confirmedProviderReference,
        requestStatus: persisted.requestStatus,
        providerRequest: created.providerRequest === true,
        submitted: created.providerRequest === true,
        httpStatus: Number(created.httpStatus) || 0,
        providerDetail: safeProviderDetail,
        retried: false,
        pickedUp: false,
        dispatched: false,
        changesOrder: false,
        manifestReference,
        expectedPackageCount: shipments.length,
        timezone: DELHIVERY_PICKUP_CONTRACT.timezone,
        contract: DELHIVERY_PICKUP_CONTRACT,
        classified: classifyPickupResponse(
          confirmedProviderReference ? { pickup_id: confirmedProviderReference } : {}
        ),
        closeGateAfterAttempt: true,
      },
      counters,
    };
  } catch (error) {
    return {
      httpStatus: clean(error?.code) === "PICKUP_DUPLICATE" ? 409 : 500,
      body: {
        ok: false,
        code: clean(error?.code) || "PICKUP_PERSIST_FAILED",
        message: clean(error?.message) || "Pickup persistence failed.",
        providerRequest: created.providerRequest === true,
        retried: false,
        pickedUp: false,
        dispatched: false,
        changesOrder: false,
        closeGateAfterAttempt: true,
      },
      counters,
    };
  }
}

export const __testables = {
  inspectPickupClaimScopeSchema,
  loadActivePickupForFacilityDate,
  loadSavedManifest,
  loadBookedShipments,
};
