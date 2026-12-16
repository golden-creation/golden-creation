import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  F36_ORPHAN_TARGET,
  F36_OWNER_RECOVERY_AUTHORIZATION,
  runPreDispatchOrphanRecoveryF36,
} from "../services/delhivery-pre-dispatch-orphan-recovery.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import { main as recoveryCommandMain } from "../scripts/run-pre-dispatch-orphan-recovery-f36.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routesSource = fs.readFileSync(path.join(here, "../routes/admin.routes.js"), "utf8");
const serviceSource = fs.readFileSync(path.join(here, "../services/delhivery-pre-dispatch-orphan-recovery.js"), "utf8");

const target = F36_ORPHAN_TARGET;

function providerAbsence(overrides = {}) {
  return {
    verified: true,
    noAwbFound: true,
    noPackageFound: true,
    ambiguous: false,
    awbPresent: false,
    packagePresent: false,
    method: "delhivery_dashboard_manual",
    ...overrides,
  };
}

function seedOrphan(overrides = {}) {
  const packing = {
    id: target.packingShipmentId,
    order_id: target.orderId,
    order_number: target.orderNumber,
    booking_reference: target.packingBookingReference,
    parcel_reference: target.parcelReference,
    booking_status: target.packingStatus,
    awb_number: null,
    shipment_type: null,
    cod_amount: 0,
    created_by: 7,
    created_at: "2026-12-16 06:00:00",
    provider_status: null,
    ...(overrides.packing || {}),
  };
  const shipment = {
    id: target.shipmentId,
    order_id: target.orderId,
    order_number: target.orderNumber,
    booking_reference: target.bookingReference,
    parcel_reference: target.parcelReference,
    booking_status: target.shipmentStatus,
    awb_number: null,
    shipment_type: target.shipmentType,
    cod_amount: target.codAmount,
    created_by: 7,
    created_at: target.createdAtPrefix,
    provider_status: null,
    updated_by: null,
    ...(overrides.shipment || {}),
  };
  const attempt = {
    id: target.attemptId,
    shipment_id: target.shipmentId,
    attempt_status: target.attemptStatus,
    provider_reference: null,
    error_code: null,
    created_by: 7,
    created_at: target.createdAtPrefix,
    ...(overrides.attempt || {}),
  };
  return {
    shipments: [packing, shipment, ...(overrides.extraShipments || [])],
    attempts: [attempt, ...(overrides.extraAttempts || [])],
    nextAttemptId: Math.max(target.attemptId, ...(overrides.extraAttempts || []).map((row) => row.id || 0)) + 1,
    commitCount: 0,
    rollbackCount: 0,
    failOn: overrides.failOn || null,
  };
}

function createHarness(seed) {
  const state = seedOrphan(seed);

  async function handleQuery(sql, params = []) {
    const text = String(sql);
    if (state.failOn && text.includes(state.failOn)) {
      const error = new Error("injected failure");
      error.code = "INJECTED_FAILURE";
      throw error;
    }

    if (text.includes("FROM delhivery_shipments WHERE id = ?") && text.includes("FOR UPDATE")) {
      const row = state.shipments.find((item) => Number(item.id) === Number(params[0]));
      return row ? [{ ...row }] : [];
    }
    if (text.includes("FROM delhivery_shipments WHERE id = ?") && !text.includes("FOR UPDATE")) {
      const row = state.shipments.find((item) => Number(item.id) === Number(params[0]));
      return row ? [{ ...row }] : [];
    }
    if (text.includes("FROM delhivery_booking_attempts WHERE shipment_id = ?") && text.includes("FOR UPDATE")) {
      return state.attempts
        .filter((item) => Number(item.shipment_id) === Number(params[0]))
        .map((item) => ({ ...item }));
    }
    if (text.startsWith("INSERT INTO delhivery_booking_attempts")) {
      const id = state.nextAttemptId++;
      state.attempts.push({
        id,
        shipment_id: params[0],
        attempt_status: params[1],
        error_code: params[2],
        provider_reference: null,
        created_by: params[3],
        created_at: "2026-12-16 07:20:00",
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_booking_attempts")) {
      const [status, errorCode, id, shipmentId] = params;
      const row = state.attempts.find((item) => (
        Number(item.id) === Number(id) && Number(item.shipment_id) === Number(shipmentId)
      ));
      if (!row || row.attempt_status !== "in_flight" || (row.provider_reference != null && row.provider_reference !== "")) {
        return { affectedRows: 0 };
      }
      row.attempt_status = status;
      row.error_code = errorCode;
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_shipments")) {
      const [status, bookingReference, updatedBy, id, orderId, originalReference, parcelReference] = params;
      const row = state.shipments.find((item) => Number(item.id) === Number(id));
      if (
        !row
        || Number(row.order_id) !== Number(orderId)
        || row.booking_reference !== originalReference
        || row.booking_status !== "booking_pending"
        || (row.awb_number != null && row.awb_number !== "")
        || row.parcel_reference !== parcelReference
      ) {
        return { affectedRows: 0 };
      }
      row.booking_status = status;
      row.booking_reference = bookingReference;
      row.updated_by = updatedBy;
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected F36 SQL: ${text}`);
  }

  return {
    state,
    runTransaction: async (work) => {
      const snapshot = {
        shipments: state.shipments.map((row) => ({ ...row })),
        attempts: state.attempts.map((row) => ({ ...row })),
        nextAttemptId: state.nextAttemptId,
      };
      try {
        const result = await work(handleQuery);
        state.commitCount += 1;
        return result;
      } catch (error) {
        state.shipments.splice(0, state.shipments.length, ...snapshot.shipments.map((row) => ({ ...row })));
        state.attempts.splice(0, state.attempts.length, ...snapshot.attempts.map((row) => ({ ...row })));
        state.nextAttemptId = snapshot.nextAttemptId;
        state.rollbackCount += 1;
        throw error;
      }
    },
  };
}

function baseInput(harness, overrides = {}) {
  return {
    ownerAuthorization: F36_OWNER_RECOVERY_AUTHORIZATION,
    confirmExactTarget: true,
    adminId: 7,
    providerAbsenceVerification: providerAbsence(),
    runTransaction: harness.runTransaction,
    // Fake-only: recovery execute still requires closed gates in production/CLI.
    isolatedTestClosedGates: true,
    ...overrides,
  };
}

test("F36 safety gates stay closed and recovery is not an HTTP route", () => {
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(routesSource.includes("runPreDispatchOrphanRecoveryF36"), false);
  assert.equal(/pre-dispatch-orphan|orphan-recovery-f36/i.test(routesSource), false);
  assert.match(serviceSource, /F36_OWNER_RECOVERY_AUTHORIZATION/);
  assert.match(serviceSource, /108-1-abandoned-3/);
});

test("F36 successful orphan recovery releases parcel key and preserves packing plus audit ref", async () => {
  const harness = createHarness();
  const packingBefore = { ...harness.state.shipments.find((row) => row.id === 2) };
  const result = await runPreDispatchOrphanRecoveryF36(baseInput(harness));

  assert.equal(result.ok, true, result.code || result.message);
  assert.equal(result.recovered, true);
  assert.equal(result.providerRequest, false);
  assert.equal(result.changesOrder, false);
  assert.equal(result.packingPreserved, true);
  assert.equal(result.originalBookingReference, "108-1");
  assert.equal(result.abandonedBookingReference, "108-1-abandoned-3");
  assert.equal(result.bookingStatus, "failed");
  assert.equal(result.attemptStatus, "failed");
  assert.equal(harness.state.commitCount, 1);
  assert.equal(harness.state.rollbackCount, 0);

  const orphan = harness.state.shipments.find((row) => row.id === 3);
  assert.equal(orphan.booking_status, "failed");
  assert.equal(orphan.booking_reference, "108-1-abandoned-3");
  assert.equal(orphan.awb_number, null);

  const closedAttempt = harness.state.attempts.find((row) => row.id === 1);
  assert.equal(closedAttempt.attempt_status, "failed");
  assert.equal(closedAttempt.error_code, "RESERVATION_REPOSITORY_REQUIRED");

  const audit = harness.state.attempts.find((row) => row.id === result.auditAttemptId);
  assert.ok(audit);
  assert.equal(audit.attempt_status, "not_sent");
  assert.match(audit.error_code, /orig_ref=108-1/);
  assert.match(audit.error_code, /RESERVATION_REPOSITORY_REQUIRED/);

  const packingAfter = harness.state.shipments.find((row) => row.id === 2);
  assert.deepEqual({
    id: packingAfter.id,
    booking_status: packingAfter.booking_status,
    booking_reference: packingAfter.booking_reference,
    awb_number: packingAfter.awb_number,
  }, {
    id: packingBefore.id,
    booking_status: packingBefore.booking_status,
    booking_reference: packingBefore.booking_reference,
    awb_number: packingBefore.awb_number,
  });
});

test("F36 rejects AWB or provider reference present", async () => {
  const awbHarness = createHarness({ shipment: { awb_number: "REALAWB123" } });
  const awb = await runPreDispatchOrphanRecoveryF36(baseInput(awbHarness));
  assert.equal(awb.ok, false);
  assert.equal(awb.code, "AWB_PRESENT");
  assert.equal(awbHarness.state.shipments.find((row) => row.id === 3).booking_status, "booking_pending");

  const refHarness = createHarness({ attempt: { provider_reference: "prov-1" } });
  const ref = await runPreDispatchOrphanRecoveryF36(baseInput(refHarness));
  assert.equal(ref.ok, false);
  assert.equal(ref.code, "PROVIDER_REFERENCE_PRESENT");
  assert.equal(refHarness.state.attempts.find((row) => row.id === 1).attempt_status, "in_flight");
});

test("F36 rejects dispatch grant present", async () => {
  const harness = createHarness({
    attempt: { attempt_status: "dispatch_granted" },
  });
  // attempt status unexpected fires first when the exact attempt is dispatch_granted
  const grantedExact = await runPreDispatchOrphanRecoveryF36(baseInput(harness));
  assert.equal(grantedExact.ok, false);
  assert.equal(grantedExact.code, "ATTEMPT_STATUS_UNEXPECTED");

  const sibling = createHarness({
    extraAttempts: [{
      id: 99,
      shipment_id: 3,
      attempt_status: "dispatch_granted",
      provider_reference: null,
      error_code: "",
      created_by: 7,
      created_at: target.createdAtPrefix,
    }],
  });
  const grantedSibling = await runPreDispatchOrphanRecoveryF36(baseInput(sibling));
  assert.equal(grantedSibling.ok, false);
  assert.equal(grantedSibling.code, "DISPATCH_GRANT_PRESENT");
  assert.equal(sibling.state.shipments.find((row) => row.id === 3).booking_reference, "108-1");
});

test("F36 rejects missing provider verification and missing owner authorization", async () => {
  const harness = createHarness();
  const missing = await runPreDispatchOrphanRecoveryF36(baseInput(harness, {
    providerAbsenceVerification: undefined,
  }));
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "PROVIDER_ABSENCE_NOT_VERIFIED");

  const ambiguous = await runPreDispatchOrphanRecoveryF36(baseInput(harness, {
    providerAbsenceVerification: providerAbsence({ ambiguous: true }),
  }));
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, "PROVIDER_ABSENCE_AMBIGUOUS");

  const unauthorized = await runPreDispatchOrphanRecoveryF36(baseInput(harness, {
    ownerAuthorization: "not-a-symbol",
  }));
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.code, "OWNER_AUTHORIZATION_REQUIRED");
});

test("F36 rejects incorrect identity or unexpected status", async () => {
  const wrongRef = await runPreDispatchOrphanRecoveryF36(baseInput(createHarness({
    shipment: { booking_reference: "108-9" },
  })));
  assert.equal(wrongRef.code, "BOOKING_REFERENCE_MISMATCH");

  const wrongStatus = await runPreDispatchOrphanRecoveryF36(baseInput(createHarness({
    shipment: { booking_status: "reconciliation_required" },
  })));
  assert.equal(wrongStatus.code, "SHIPMENT_STATUS_UNEXPECTED");

  const wrongCod = await runPreDispatchOrphanRecoveryF36(baseInput(createHarness({
    shipment: { cod_amount: 100 },
  })));
  assert.equal(wrongCod.code, "COD_AMOUNT_MISMATCH");

  const wrongPacking = await runPreDispatchOrphanRecoveryF36(baseInput(createHarness({
    packing: { booking_status: "booked" },
  })));
  assert.equal(wrongPacking.code, "PACKING_IDENTITY_MISMATCH");
});

test("F36 transaction rollback leaves orphan and packing unchanged", async () => {
  const harness = createHarness({ failOn: "UPDATE delhivery_shipments" });
  const result = await runPreDispatchOrphanRecoveryF36(baseInput(harness));
  assert.equal(result.ok, false);
  assert.equal(result.code, "INJECTED_FAILURE");
  assert.equal(harness.state.rollbackCount, 1);
  assert.equal(harness.state.commitCount, 0);
  assert.equal(result.recovered, false);
  assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_status, "booking_pending");
  assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_reference, "108-1");
  assert.equal(harness.state.attempts.find((row) => row.id === 1).attempt_status, "in_flight");
  assert.equal(harness.state.attempts.length, 1);
  assert.equal(harness.state.shipments.find((row) => row.id === 2).booking_status, "packing_saved");
  assert.equal(harness.state.shipments.find((row) => row.id === 2).booking_reference, "packing-108");
});

test("F36 repeated recovery execution is rejected", async () => {
  const harness = createHarness();
  const first = await runPreDispatchOrphanRecoveryF36(baseInput(harness));
  assert.equal(first.ok, true);
  const second = await runPreDispatchOrphanRecoveryF36(baseInput(harness));
  assert.equal(second.ok, false);
  assert.equal(second.code, "ORPHAN_ALREADY_RECOVERED");
  assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_reference, "108-1-abandoned-3");
  const auditCount = harness.state.attempts.filter((row) => String(row.error_code || "").includes("orig_ref=108-1")).length;
  assert.equal(auditCount, 1);
});

test("F36 original packing preservation is asserted after recovery", async () => {
  const harness = createHarness();
  const result = await runPreDispatchOrphanRecoveryF36(baseInput(harness));
  assert.equal(result.ok, true);
  assert.equal(result.packingShipmentId, 2);
  const packing = harness.state.shipments.find((row) => row.id === 2);
  assert.equal(packing.booking_status, "packing_saved");
  assert.equal(packing.booking_reference, "packing-108");
  assert.equal(packing.awb_number, null);
  assert.equal(packing.order_id, 108);
});

test("F36 operational command dry-run stays read-only and unrouted", async () => {
  const help = await recoveryCommandMain(["--help"]);
  assert.equal(help.dryRun, true);
  assert.equal(help.executed, false);

  const dry = await recoveryCommandMain(["--dry-run"]);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.executed, false);
  assert.equal(dry.writes, 0);
  assert.equal(dry.automaticBooking, false);
  assert.equal(dry.httpRoute, false);
  assert.equal(dry.gates.closed, true);
  assert.equal(dry.gates.singleOrderBookingEnabled, false);
});

test("F36 recovery execute proceeds when booking gates are closed", async () => {
  const harness = createHarness();
  const recovered = await runPreDispatchOrphanRecoveryF36(baseInput(harness, {
    isolatedTestClosedGates: false,
  }));
  assert.equal(recovered.ok, true, recovered.code || recovered.message);
  assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_status, "failed");
  assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_reference, "108-1-abandoned-3");
});
