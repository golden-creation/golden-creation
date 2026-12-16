/**
 * STEP 29-F55 — Guarded admin pickup request flow.
 * Production composition mirrors booking deps. Source gate stays closed until
 * separate owner approval. Never marks a shipment picked up from a request alone.
 */

import {
  DELHIVERY_PICKUP_CONTRACT,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  ISOLATED_FAKE_PICKUP,
  buildPickupRequest,
  classifyPickupResponse,
  createPickupRequest,
  prepareLocalPickupRequest,
} from "./delhivery-pickup.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "./delhivery-serviceability.js";

function clean(value) {
  return String(value ?? "").trim();
}

function moneyCount(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : 0;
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
  pickupExecutionEnabled = DELHIVERY_PICKUP_EXECUTION_ENABLED,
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

async function loadActivePickupForLocation(query, pickupLocation) {
  if (typeof query !== "function") return null;
  const rows = await query(
    `SELECT id, request_reference AS requestReference, request_status AS requestStatus,
            provider_reference AS providerReference, pickup_location AS pickupLocation
       FROM delhivery_pickup_requests
      WHERE pickup_location = ?
        AND request_status IN ('requested', 'reconciliation_required')
      LIMIT 1`,
    [clean(pickupLocation)]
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

  const active = await loadActivePickupForLocation(deps.query, pickupLocation);
  if (active) {
    return {
      httpStatus: 409,
      body: {
        ok: false,
        code: "PICKUP_DUPLICATE",
        message: "An open pickup request must be resolved first.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
        existingRequestReference: active.requestReference || null,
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
    });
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

  if (created.outcome === "not_sent") {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        code: created.errorCode || "PICKUP_NOT_SENT",
        message: "Pickup was not submitted to the provider.",
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
        contract: DELHIVERY_PICKUP_CONTRACT,
      },
      counters,
    };
  }

  const requestReference = `PU-${Date.now()}-${moneyCount(admin.id)}`;
  const requestStatus = created.outcome === "requested" ? "requested" : "reconciliation_required";

  try {
    const persisted = await deps.runTransaction(async (query) => {
      counters.persistCalls += 1;
      const duplicate = await loadActivePickupForLocation(query, pickupLocation);
      if (duplicate) {
        const error = new Error("An open pickup request must be resolved first.");
        error.code = "PICKUP_DUPLICATE";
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
          created.providerReference || null,
          requestStatus,
          Number(admin.id),
        ]
      );
      const pickupRequestId = Number(inserted?.insertId);
      if (!Number.isInteger(pickupRequestId) || pickupRequestId <= 0) {
        const error = new Error("Pickup request persistence failed.");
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
        [pickupRequestId, requestStatus, created.errorCode || "", Number(admin.id)]
      );
      return { pickupRequestId, requestReference, requestStatus };
    });

    return {
      httpStatus: requestStatus === "requested" ? 201 : 409,
      body: {
        ok: requestStatus === "requested",
        code: requestStatus === "requested" ? "" : (created.errorCode || "PICKUP_RESPONSE_AMBIGUOUS"),
        pickupRequestId: persisted.pickupRequestId,
        requestReference: persisted.requestReference,
        providerReference: created.providerReference || null,
        requestStatus: persisted.requestStatus,
        providerRequest: created.providerRequest === true,
        submitted: created.providerRequest === true,
        pickedUp: false,
        changesOrder: false,
        manifestReference,
        expectedPackageCount: shipments.length,
        contract: DELHIVERY_PICKUP_CONTRACT,
        classified: classifyPickupResponse({ pickup_id: created.providerReference }),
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
        pickedUp: false,
        changesOrder: false,
      },
      counters,
    };
  }
}

export const __testables = {
  loadActivePickupForLocation,
  loadSavedManifest,
  loadBookedShipments,
};
