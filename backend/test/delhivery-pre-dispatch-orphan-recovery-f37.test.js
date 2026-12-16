import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  F36_ORPHAN_TARGET,
  F36_OWNER_RECOVERY_AUTHORIZATION,
  F36_SCHEMA_LIMITS,
  assertF36RecoveredStateClearsRebookingBlocks,
  assertF36SchemaCompatibility,
  inspectPreDispatchOrphanRecoveryF36,
  runPreDispatchOrphanRecoveryF36,
} from "../services/delhivery-pre-dispatch-orphan-recovery.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import {
  main as recoveryCommandMain,
  resolveProductionRunTransaction,
} from "../scripts/run-pre-dispatch-orphan-recovery-f36.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routesSource = fs.readFileSync(path.join(here, "../routes/admin.routes.js"), "utf8");
const migration = fs.readFileSync(path.join(here, "../scripts/delhivery-shipment-migration.sql"), "utf8");
const serverSource = fs.readFileSync(path.join(here, "../server.js"), "utf8");
const cliSource = fs.readFileSync(path.join(here, "../scripts/run-pre-dispatch-orphan-recovery-f36.mjs"), "utf8");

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

function seedState() {
  return {
    shipments: [
      {
        id: 2,
        order_id: 108,
        order_number: "108",
        booking_reference: "packing-108",
        parcel_reference: "1",
        booking_status: "packing_saved",
        awb_number: null,
        shipment_type: null,
        cod_amount: 0,
        created_at: "2026-12-16 06:00:00",
        provider_status: null,
      },
      {
        id: 3,
        order_id: 108,
        order_number: "108",
        booking_reference: "108-1",
        parcel_reference: "1",
        booking_status: "booking_pending",
        awb_number: null,
        shipment_type: "forward",
        cod_amount: 2425,
        created_at: "2026-12-16 07:12:44",
        provider_status: null,
        updated_by: null,
      },
    ],
    attempts: [
      {
        id: 1,
        shipment_id: 3,
        attempt_status: "in_flight",
        provider_reference: null,
        error_code: null,
        created_by: 7,
      },
    ],
    nextAttemptId: 2,
    writes: 0,
  };
}

function createHarness(state = seedState()) {
  async function query(sql, params = []) {
    const text = String(sql);
    if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(text)) {
      state.writes += 1;
    }
    if (text.includes("FROM delhivery_shipments WHERE id = ?")) {
      const row = state.shipments.find((item) => Number(item.id) === Number(params[0]));
      return row ? [{ ...row }] : [];
    }
    if (text.includes("FROM delhivery_booking_attempts WHERE shipment_id = ?")) {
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
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_booking_attempts")) {
      const [status, errorCode, id, shipmentId] = params;
      const row = state.attempts.find((item) => Number(item.id) === Number(id) && Number(item.shipment_id) === Number(shipmentId));
      if (!row || row.attempt_status !== "in_flight") return { affectedRows: 0 };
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
        || row.parcel_reference !== parcelReference
      ) {
        return { affectedRows: 0 };
      }
      row.booking_status = status;
      row.booking_reference = bookingReference;
      row.updated_by = updatedBy;
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected F37 SQL: ${text}`);
  }

  return {
    state,
    query,
    runTransaction: async (work) => work(query),
  };
}

test("F37 schema compatibility and supported terminal statuses clear rebooking blockers", () => {
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);

  assert.match(migration, /UNIQUE KEY uq_delhivery_booking_reference/);
  assert.match(migration, /UNIQUE KEY uq_delhivery_active_parcel/);
  assert.match(migration, /booking_status IN \('booking_pending', 'booked', 'reconciliation_required'\)/);
  assert.match(migration, /error_code VARCHAR\(80\)/);
  assert.match(migration, /booking_reference VARCHAR\(80\)/);

  const schema = assertF36SchemaCompatibility();
  assert.equal(schema.ok, true, schema.issues?.join("; "));
  assert.ok(target.releaseErrorCode.length <= F36_SCHEMA_LIMITS.errorCodeMax);
  assert.ok(target.abandonedBookingReference.length <= F36_SCHEMA_LIMITS.bookingReferenceMax);
  assert.equal(F36_SCHEMA_LIMITS.activeBookingStatuses.includes("failed"), false);
  assert.equal(F36_SCHEMA_LIMITS.unresolvedAttemptStatuses.includes("failed"), false);
  assert.equal(F36_SCHEMA_LIMITS.unresolvedAttemptStatuses.includes("not_sent"), false);

  const clearance = assertF36RecoveredStateClearsRebookingBlocks({
    shipment: {
      booking_status: "failed",
      booking_reference: "108-1-abandoned-3",
    },
    attempt: { attempt_status: "failed" },
    auditAttempt: { attempt_status: "not_sent" },
    packing: { id: 2, booking_status: "packing_saved" },
  });
  assert.equal(clearance.ok, true, clearance.code);
  assert.equal(clearance.activeParcelKeyHeld, false);
  assert.equal(clearance.originalBookingReferenceFree, true);
  assert.equal(clearance.attemptUnresolved, false);
  assert.equal(clearance.packingPreserved, true);
});

test("F37 dry-run is read-only and matches exact orphan target via fake query", async () => {
  const harness = createHarness();
  const writesBefore = harness.state.writes;
  const result = await inspectPreDispatchOrphanRecoveryF36({ query: harness.query });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.dryRun, true);
  assert.equal(result.writes, 0);
  assert.equal(result.recovered, false);
  assert.equal(result.providerRequest, false);
  assert.equal(harness.state.writes, writesBefore);
  assert.equal(result.observed.bookingReference, "108-1");
  assert.equal(result.observed.attemptStatus, "in_flight");
  assert.equal(result.packingPreserved, true);

  const cliDry = await recoveryCommandMain(["--dry-run"], { query: harness.query });
  assert.equal(cliDry.ok, true);
  assert.equal(cliDry.dryRun, true);
  assert.equal(cliDry.executed, false);
  assert.equal(cliDry.writes, 0);
  assert.equal(cliDry.automaticBooking, false);
  assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_status, "booking_pending");
});

test("F37 executor wires trusted runTransaction; CLI execute refuses while booking gate is open", async () => {
  const harness = createHarness();
  const previous = process.env.F36_ORPHAN_RECOVERY_EXECUTE;
  const previousAdmin = process.env.F36_ORPHAN_RECOVERY_ADMIN_ID;
  const previousToken = process.env.F36_ORPHAN_RECOVERY_OWNER_TOKEN;
  process.env.F36_ORPHAN_RECOVERY_EXECUTE = "1";
  process.env.F36_ORPHAN_RECOVERY_ADMIN_ID = "7";
  process.env.F36_ORPHAN_RECOVERY_OWNER_TOKEN = "F36_OWNER_RECOVERY_AUTHORIZATION";
  try {
    const injected = await resolveProductionRunTransaction({ runTransaction: harness.runTransaction });
    assert.equal(injected, harness.runTransaction);

    const refused = await recoveryCommandMain([
      "--execute",
      "--confirm-exact-target",
      "--provider-absence-verified",
      "--owner-authorized",
    ], {
      runTransaction: harness.runTransaction,
      ownerAuthorization: F36_OWNER_RECOVERY_AUTHORIZATION,
      providerAbsenceVerification: providerAbsence(),
      adminId: 7,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "BOOKING_GATES_OPEN");
    assert.equal(refused.executed, false);
    assert.equal(harness.state.shipments.find((row) => row.id === 3).booking_reference, "108-1");

    const recovered = await runPreDispatchOrphanRecoveryF36({
      ownerAuthorization: F36_OWNER_RECOVERY_AUTHORIZATION,
      confirmExactTarget: true,
      adminId: 7,
      providerAbsenceVerification: providerAbsence(),
      runTransaction: harness.runTransaction,
      isolatedTestClosedGates: true,
    });
    assert.equal(recovered.ok, true, recovered.code || recovered.message);
    assert.equal(recovered.abandonedBookingReference, "108-1-abandoned-3");
    assert.equal(harness.state.shipments.find((row) => row.id === 2).booking_status, "packing_saved");

    const clearance = assertF36RecoveredStateClearsRebookingBlocks({
      shipment: harness.state.shipments.find((row) => row.id === 3),
      attempt: harness.state.attempts.find((row) => row.id === 1),
      auditAttempt: harness.state.attempts.find((row) => Number(row.id) === Number(recovered.auditAttemptId)),
      packing: harness.state.shipments.find((row) => row.id === 2),
    });
    assert.equal(clearance.ok, true, clearance.code);
  } finally {
    if (previous === undefined) delete process.env.F36_ORPHAN_RECOVERY_EXECUTE;
    else process.env.F36_ORPHAN_RECOVERY_EXECUTE = previous;
    if (previousAdmin === undefined) delete process.env.F36_ORPHAN_RECOVERY_ADMIN_ID;
    else process.env.F36_ORPHAN_RECOVERY_ADMIN_ID = previousAdmin;
    if (previousToken === undefined) delete process.env.F36_ORPHAN_RECOVERY_OWNER_TOKEN;
    else process.env.F36_ORPHAN_RECOVERY_OWNER_TOKEN = previousToken;
  }
});

test("F37 has no HTTP route and no startup/deploy auto-recovery or auto-booking", () => {
  assert.equal(routesSource.includes("runPreDispatchOrphanRecoveryF36"), false);
  assert.equal(/orphan-recovery|pre-dispatch-orphan/i.test(routesSource), false);
  assert.equal(serverSource.includes("runPreDispatchOrphanRecoveryF36"), false);
  assert.equal(serverSource.includes("run-pre-dispatch-orphan-recovery-f36"), false);
  assert.match(cliSource, /createProductionBookingRunTransaction/);
  assert.match(cliSource, /automaticBooking: false/);
  assert.match(cliSource, /Never auto-runs on deploy\/startup/);
});

test("F37 recovery service still rejects open-path booking side effects", async () => {
  const harness = createHarness();
  const result = await runPreDispatchOrphanRecoveryF36({
    ownerAuthorization: F36_OWNER_RECOVERY_AUTHORIZATION,
    confirmExactTarget: true,
    adminId: 7,
    providerAbsenceVerification: providerAbsence(),
    runTransaction: harness.runTransaction,
    isolatedTestClosedGates: true,
  });
  assert.equal(result.ok, true, result.code || result.message);
  assert.equal(result.providerRequest, false);
  assert.equal(result.changesOrder, false);
  assert.equal(Object.prototype.hasOwnProperty.call(result, "bookingAuthorized"), false);
});
