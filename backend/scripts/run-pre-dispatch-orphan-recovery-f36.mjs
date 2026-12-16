/**
 * Restricted one-time operational command for STEP 29-F36 / F37.
 *
 * Not registered on any HTTP route. Never opens booking gates.
 * Never calls Delhivery. Never auto-runs on deploy/startup.
 * Never retries booking after recovery.
 *
 * Dry-run (default / --dry-run):
 *   Read-only. With injected deps.query, SELECTs only.
 *   Without inject, prints static schema/gate/target report (no DB).
 *
 * Separately authorized execute:
 *   Requires --execute, F36_ORPHAN_RECOVERY_EXECUTE=1,
 *   --confirm-exact-target, --provider-absence-verified, --owner-authorized,
 *   F36_ORPHAN_RECOVERY_ADMIN_ID, and owner Symbol via deps or
 *   F36_ORPHAN_RECOVERY_OWNER_TOKEN=F36_OWNER_RECOVERY_AUTHORIZATION.
 *   Wires createProductionBookingRunTransaction unless deps.runTransaction is injected.
 *
 *   node scripts/run-pre-dispatch-orphan-recovery-f36.mjs --help
 *   node scripts/run-pre-dispatch-orphan-recovery-f36.mjs --dry-run
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  F36_ORPHAN_TARGET,
  F36_OWNER_RECOVERY_AUTHORIZATION,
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

function printHelp() {
  console.log(`F36/F37 pre-dispatch orphan recovery command

Exact target: order ${F36_ORPHAN_TARGET.orderNumber}, shipment ${F36_ORPHAN_TARGET.shipmentId}, attempt ${F36_ORPHAN_TARGET.attemptId}, ref ${F36_ORPHAN_TARGET.bookingReference}

Safety gates (must remain closed):
  SINGLE_ORDER=${DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED}
  ALL_ELIGIBLE=${DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED}
  AUTHORIZED=${DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER}
  BLOCKED=${JSON.stringify([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS])}

Dry-run (read-only):
  node scripts/run-pre-dispatch-orphan-recovery-f36.mjs --dry-run

Separately authorized execute (no auto booking):
  F36_ORPHAN_RECOVERY_EXECUTE=1
  F36_ORPHAN_RECOVERY_ADMIN_ID=<positive admin id>
  F36_ORPHAN_RECOVERY_OWNER_TOKEN=F36_OWNER_RECOVERY_AUTHORIZATION
  node scripts/run-pre-dispatch-orphan-recovery-f36.mjs \\
    --execute --confirm-exact-target --provider-absence-verified --owner-authorized

No HTTP route. No deploy/startup hook. Packing ID 2 and financial records stay untouched.
`);
}

function hasFlag(argv, name) {
  return argv.includes(name);
}

function gateSnapshot() {
  return {
    singleOrderBookingEnabled: DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
    allEligibleOrdersBookingEnabled: DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
    authorizedBookingOrderNumber: DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
    blockedBookingOrderNumbers: [...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS],
    closed: DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === false
      && DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED === false,
  };
}

function buildProviderAbsenceFromFlags(argv) {
  if (!hasFlag(argv, "--provider-absence-verified")) return null;
  return {
    verified: true,
    noAwbFound: true,
    noPackageFound: true,
    ambiguous: false,
    awbPresent: false,
    packagePresent: false,
    method: "delhivery_dashboard_manual",
  };
}

function resolveOwnerAuthorization(deps = {}) {
  if (deps.ownerAuthorization === F36_OWNER_RECOVERY_AUTHORIZATION) {
    return F36_OWNER_RECOVERY_AUTHORIZATION;
  }
  if (String(process.env.F36_ORPHAN_RECOVERY_OWNER_TOKEN || "").trim() === "F36_OWNER_RECOVERY_AUTHORIZATION") {
    return F36_OWNER_RECOVERY_AUTHORIZATION;
  }
  return null;
}

async function resolveProductionRunTransaction(deps = {}) {
  if (typeof deps.runTransaction === "function") return deps.runTransaction;
  const { createProductionBookingRunTransaction } = await import("../controllers/delhivery-admin.controller.js");
  if (typeof deps.getConnection === "function") {
    return createProductionBookingRunTransaction(deps.getConnection);
  }
  return createProductionBookingRunTransaction();
}

/**
 * @param {string[]} argv
 * @param {object} [deps] - test injects: query, runTransaction, getConnection, ownerAuthorization, providerAbsenceVerification, adminId
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  if (hasFlag(argv, "--help") || hasFlag(argv, "-h")) {
    printHelp();
    return { ok: true, dryRun: true, executed: false, help: true, gates: gateSnapshot() };
  }

  const schema = assertF36SchemaCompatibility();
  const gates = gateSnapshot();
  const executeRequested = hasFlag(argv, "--execute")
    && String(process.env.F36_ORPHAN_RECOVERY_EXECUTE || "").trim() === "1";
  const dryRunRequested = !executeRequested
    || hasFlag(argv, "--dry-run")
    || argv.length === 0;

  if (!gates.closed) {
    return {
      ok: false,
      code: "BOOKING_GATES_OPEN",
      message: "Recovery requires closed single-order and all-eligible booking gates.",
      dryRun: !executeRequested,
      executed: false,
      gates,
      schema,
    };
  }

  if (!schema.ok) {
    return {
      ok: false,
      code: schema.code,
      message: "Schema compatibility checks failed.",
      dryRun: true,
      executed: false,
      gates,
      schema,
    };
  }

  if (dryRunRequested && !executeRequested) {
    if (typeof deps.query === "function") {
      const inspected = await inspectPreDispatchOrphanRecoveryF36({ query: deps.query });
      return {
        ...inspected,
        executed: false,
        gates,
        automaticBooking: false,
        httpRoute: false,
      };
    }
    printHelp();
    return {
      ok: true,
      code: "",
      message: "Static dry-run report only. No database connection opened.",
      dryRun: true,
      executed: false,
      writes: 0,
      providerRequest: false,
      changesOrder: false,
      automaticBooking: false,
      httpRoute: false,
      gates,
      schema,
      target: {
        orderNumber: F36_ORPHAN_TARGET.orderNumber,
        shipmentId: F36_ORPHAN_TARGET.shipmentId,
        attemptId: F36_ORPHAN_TARGET.attemptId,
        bookingReference: F36_ORPHAN_TARGET.bookingReference,
        abandonedBookingReference: F36_ORPHAN_TARGET.abandonedBookingReference,
        packingShipmentId: F36_ORPHAN_TARGET.packingShipmentId,
      },
    };
  }

  if (!hasFlag(argv, "--confirm-exact-target")
    || !hasFlag(argv, "--provider-absence-verified")
    || !hasFlag(argv, "--owner-authorized")) {
    return {
      ok: false,
      code: "CONFIRMATION_FLAGS_REQUIRED",
      message: "Execute requires --confirm-exact-target --provider-absence-verified --owner-authorized.",
      executed: false,
      dryRun: false,
      gates,
      schema,
    };
  }

  const ownerAuthorization = resolveOwnerAuthorization(deps);
  if (ownerAuthorization !== F36_OWNER_RECOVERY_AUTHORIZATION) {
    return {
      ok: false,
      code: "OWNER_AUTHORIZATION_REQUIRED",
      message: "Explicit owner recovery authorization is required.",
      executed: false,
      gates,
      schema,
    };
  }

  const adminId = Number(
    deps.adminId != null ? deps.adminId : process.env.F36_ORPHAN_RECOVERY_ADMIN_ID
  );
  if (!Number.isFinite(adminId) || adminId <= 0) {
    return {
      ok: false,
      code: "OWNER_REQUIRED",
      message: "F36_ORPHAN_RECOVERY_ADMIN_ID (or deps.adminId) must be a positive admin id.",
      executed: false,
      gates,
      schema,
    };
  }

  const providerAbsenceVerification = deps.providerAbsenceVerification || buildProviderAbsenceFromFlags(argv);
  if (!providerAbsenceVerification) {
    return {
      ok: false,
      code: "PROVIDER_ABSENCE_NOT_VERIFIED",
      message: "Verified provider absence is required.",
      executed: false,
      gates,
      schema,
    };
  }

  const runTransaction = await resolveProductionRunTransaction(deps);
  const result = await runPreDispatchOrphanRecoveryF36({
    ownerAuthorization,
    confirmExactTarget: true,
    adminId,
    providerAbsenceVerification,
    runTransaction,
  });

  return {
    ...result,
    executed: result.ok === true,
    dryRun: false,
    automaticBooking: false,
    httpRoute: false,
    gates,
    schema,
  };
}

const isMain = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  main().then((result) => {
    console.log(JSON.stringify(result, null, 2));
    if (result.ok === false) process.exitCode = 1;
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

export {
  printHelp,
  gateSnapshot,
  resolveProductionRunTransaction,
  runPreDispatchOrphanRecoveryF36,
  inspectPreDispatchOrphanRecoveryF36,
  assertF36SchemaCompatibility,
  F36_ORPHAN_TARGET,
  F36_OWNER_RECOVERY_AUTHORIZATION,
};
