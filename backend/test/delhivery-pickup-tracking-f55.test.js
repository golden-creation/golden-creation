/**
 * STEP 29-F55 — Fake-only pickup + live tracking composition regressions.
 * No database, provider network, pickup submission, or booking.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  ISOLATED_FAKE_PICKUP,
  addIstCalendarDays,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
} from "../services/delhivery-lifecycle.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import { DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED } from "../services/delhivery-release-candidate.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";
import {
  buildProductionPickupRequestDeps,
  runAdminDelhiveryPickup,
} from "../services/delhivery-admin-pickup-flow.js";
import { legacyEligibilityRows } from "./delhivery-pickup-eligibility-fixtures.js";
import {
  buildProductionManualTrackingDeps,
  runManualLiveTracking,
} from "../services/delhivery-admin-tracking-flow.js";

const FACILITY = REGISTERED_DELHIVERY_PICKUP_FACILITY;
const FUTURE_MANIFEST_REFERENCE = "GC-MF-FUTURE-055";
const FUTURE_PICKUP_DATE = addIstCalendarDays(istPickupCalendarDate(), 1);
const FUTURE_PICKUP_TIME = "13:30:00";
const FUTURE_SHIPMENT_ID = 55;
const FUTURE_AWB = "48351010005555";

function admin() {
  return { id: 7, role: "operations", permissions: ["shipping"] };
}

function fakeEnv() {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-f55",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token-f55",
    DELHIVERY_ORIGIN_PIN: "122001",
    DELHIVERY_PICKUP_LOCATION: FACILITY,
    DELHIVERY_TIMEOUT_MS: "10000",
  };
}

function createPickupHarness() {
  const state = {
    manifests: [{ id: 1, manifest_reference: FUTURE_MANIFEST_REFERENCE }],
    shipments: [{
      id: FUTURE_SHIPMENT_ID,
      order_id: 122,
      order_number: "122",
      awb_number: FUTURE_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
    }],
    pickups: [],
    pickupShipments: [],
    pickupAttempts: [],
    nextPickupId: 1,
  };

  async function query(sql, params = []) {
    const text = String(sql);
    const eligibility = legacyEligibilityRows(state, text, params);
    if (eligibility) return eligibility;
    if (text.includes("FROM delhivery_manifests")) {
      return state.manifests.filter((row) => String(row.manifest_reference) === String(params[0]));
    }
    if (text.includes("FROM delhivery_shipments") && text.includes("id IN")) {
      const ids = params.map(Number);
      return state.shipments
        .filter((row) => ids.includes(Number(row.id)))
        .map((row) => ({
          id: row.id,
          orderId: row.order_id,
          orderNumber: row.order_number,
          awbNumber: row.awb_number,
          bookingStatus: row.booking_status,
          pickupLocation: row.pickup_location,
          parcelReference: row.parcel_reference,
        }));
    }
    if (text.includes("information_schema.COLUMNS")) {
      return [{ columnName: "active_facility_date_key" }];
    }
    if (text.includes("information_schema.STATISTICS")) {
      return [{ indexName: "uq_delhivery_pickup_active_facility_date" }];
    }
    if (text.includes("FROM delhivery_pickup_requests") && text.includes("request_status IN")) {
      return state.pickups
        .filter((row) => row.pickup_location === params[0]
          && String(row.pickup_date) === String(params[1])
          && ["requested", "reconciliation_required"].includes(row.request_status))
        .map((row) => ({
          id: row.id,
          requestReference: row.request_reference,
          requestStatus: row.request_status,
          providerReference: row.provider_reference,
          pickupLocation: row.pickup_location,
          pickupDate: row.pickup_date,
        }));
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_requests")) {
      const id = state.nextPickupId++;
      state.pickups.push({
        id,
        request_reference: params[0],
        pickup_location: params[1],
        pickup_date: params[2],
        pickup_time: params[3],
        expected_package_count: params[4],
        manifest_reference: params[5],
        provider_reference: params[6],
        request_status: params[7],
        created_by: params[8],
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_shipments")) {
      state.pickupShipments.push({ pickup_request_id: params[0], shipment_id: params[1] });
      return { insertId: state.pickupShipments.length, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_attempts")) {
      state.pickupAttempts.push({
        pickup_request_id: params[0],
        attempt_status: params[1],
        error_code: params[2],
        created_by: params[3],
      });
      return { insertId: state.pickupAttempts.length, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_pickup_requests")) {
      const row = state.pickups.find((item) => Number(item.id) === Number(params[params.length - 1]));
      if (!row) return { affectedRows: 0 };
      if (text.includes("request_status = 'failed'")) {
        if (row.request_status !== "reconciliation_required" || row.provider_reference) return { affectedRows: 0 };
        row.request_status = "failed";
        row.provider_reference = null;
        return { affectedRows: 1 };
      }
      if (row.request_status !== "reconciliation_required" || row.provider_reference) return { affectedRows: 0 };
      row.request_status = params[0];
      row.provider_reference = params[1];
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected F55 pickup SQL: ${text}`);
  }

  return {
    state,
    query,
    runTransaction: async (work) => work(query),
  };
}

test("F55 safety gates keep booking and post-pickup modules closed", () => {
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  // F66 keeps controlled pickup source gate closed after the failed live attempt.
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, true);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
});

test("F55 production pickup composition books one synthetic request and rejects duplicate (fake-only)", async () => {
  const harness = createPickupHarness();
  let fetchCalls = 0;
  const deps = buildProductionPickupRequestDeps({
    env: fakeEnv(),
    query: harness.query,
    runTransaction: harness.runTransaction,
    readConfig: () => ({ pickupLocation: FACILITY }),
    pickupExecutionEnabled: true,
    isolatedFakePickup: ISOLATED_FAKE_PICKUP,
    providerTransport: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ pickup_id: "PU-FAKE-55" }),
      };
    },
  });

  const first = await runAdminDelhiveryPickup({
    admin: admin(),
    body: {
      pickupLocation: FACILITY,
      pickupDate: FUTURE_PICKUP_DATE,
      pickupTime: FUTURE_PICKUP_TIME,
      manifestReference: FUTURE_MANIFEST_REFERENCE,
      shipmentIds: [FUTURE_SHIPMENT_ID],
    },
  }, deps);

  assert.equal(first.httpStatus, 201, first.body?.code || first.body?.message);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.pickedUp, false);
  assert.equal(first.body.changesOrder, false);
  assert.equal(first.body.providerRequest, true);
  assert.equal(first.body.providerReference, "PU-FAKE-55");
  assert.equal(first.counters.providerDispatchCalls, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(harness.state.pickups.length, 1);
  assert.equal(harness.state.pickupShipments.length, 1);

  const duplicate = await runAdminDelhiveryPickup({
    admin: admin(),
    body: {
      pickupLocation: FACILITY,
      pickupDate: FUTURE_PICKUP_DATE,
      pickupTime: FUTURE_PICKUP_TIME,
      manifestReference: FUTURE_MANIFEST_REFERENCE,
      shipmentIds: [FUTURE_SHIPMENT_ID],
    },
  }, deps);

  assert.equal(duplicate.httpStatus, 409);
  assert.equal(duplicate.body.code, "PICKUP_DUPLICATE");
  assert.equal(duplicate.body.pickedUp, false);
  assert.equal(fetchCalls, 1);
  assert.equal(harness.state.pickups.length, 1);
});

test("F55 injected closed pickup gate still refuses provider dispatch", async () => {
  const harness = createPickupHarness();
  const deps = buildProductionPickupRequestDeps({
    query: harness.query,
    runTransaction: harness.runTransaction,
    readConfig: () => ({ pickupLocation: FACILITY }),
    pickupExecutionEnabled: false,
    providerTransport: async () => {
      throw new Error("provider must not run while pickup gate is closed");
    },
  });
  const refused = await runAdminDelhiveryPickup({
    admin: admin(),
    body: {
      pickupLocation: FACILITY,
      pickupDate: FUTURE_PICKUP_DATE,
      pickupTime: FUTURE_PICKUP_TIME,
      manifestReference: FUTURE_MANIFEST_REFERENCE,
      shipmentIds: [FUTURE_SHIPMENT_ID],
    },
  }, deps);
  assert.equal(refused.httpStatus, 403);
  assert.equal(refused.body.code, "PICKUP_EXECUTION_DISABLED");
  assert.equal(refused.body.pickedUp, false);
  assert.equal(harness.state.pickups.length, 0);
});

test("F55 live tracking maps events, persists with duplicate protection, and keeps order sync gated (fake-only)", async () => {
  const events = [];
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.includes("FROM delhivery_tracking_events")) {
      return events.filter((row) => row.awb === params[0]);
    }
    if (text.includes("INSERT INTO delhivery_tracking_events")) {
      const row = {
        awb: params[0],
        rawStatus: params[1],
        statusType: params[2],
        scannedAt: params[3],
        location: params[4] || "",
      };
      if (events.some((item) => (
        item.awb === row.awb
        && item.scannedAt === row.scannedAt
        && item.rawStatus === row.rawStatus
        && item.location === row.location
      ))) {
        const error = new Error("Duplicate entry");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      events.push(row);
      return { insertId: events.length, affectedRows: 1 };
    }
    if (text.includes("UPDATE delhivery_shipments") && text.includes("provider_status")) {
      return { affectedRows: 1 };
    }
    if (text.includes("JOIN orders o") && text.includes("awb_number = ?")) {
      return [{
        id: 108,
        orderNumber: "108",
        orderStatus: "Dispatched",
        deliveryMethod: "Standard",
        codDue: 0,
      }];
    }
    if (text.includes("FROM delhivery_shipments s") && text.includes("s.order_id = ?")) {
      return [{
        awb_number: "48351010003194",
        provider_status: "UD",
        shipment_type: "forward",
      }];
    }
    throw new Error(`Unexpected F55 tracking SQL: ${text}`);
  };

  const trackingBody = {
    ShipmentData: [{
      Shipment: {
        AWB: "48351010003194",
        Status: { Status: "In Transit", StatusType: "UD", StatusDateTime: "2026-12-16T10:00:00+05:30", StatusLocation: "Gurugram hub" },
        Scans: [{ ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-16T10:00:00+05:30", ScannedLocation: "Gurugram hub" } }],
      },
    }],
  };
  const deps = buildProductionManualTrackingDeps({
    env: fakeEnv(),
    query,
    trackingExecutionEnabled: true,
    trackingPersistEnabled: true,
    orderStatusSyncEnabled: false,
    providerTransport: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(trackingBody),
    }),
  });

  const shipment = {
    id: 4,
    orderNumber: "108",
    awbNumber: "48351010003194",
    bookingStatus: "booked",
  };

  const first = await runManualLiveTracking(shipment, deps);
  assert.equal(first.ok, true, first.code);
  assert.equal(first.liveFetch, true);
  assert.equal(first.mock, false);
  assert.equal(first.providerRequest, true);
  assert.equal(first.persisted, true);
  assert.equal(first.changesOrder, false);
  assert.equal(first.orderSync.code, "ORDER_STATUS_SYNC_DISABLED");
  assert.equal(events.length, 1);

  const second = await runManualLiveTracking(shipment, {
    ...deps,
    providerTransport: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(trackingBody),
    }),
  });
  assert.equal(second.ok, true, second.code);
  assert.equal(second.persisted, true);
  assert.equal(second.duplicateProtected, true);
  assert.equal(events.length, 1);
  assert.equal(second.changesOrder, false);
});
