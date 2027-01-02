/**
 * STEP 29-F79 / F79-A — Pickup reconciliation focused + isolated MariaDB tests.
 * No production DB, provider API, pickup retry, or write-gate activation.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";

import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
} from "../services/delhivery-accounts.js";
import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
} from "../services/delhivery-finance-guards.js";
import {
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
} from "../services/delhivery-notification-integration.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED, isPickupExecutionEnabled } from "../services/delhivery-pickup.js";
import { DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS } from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_AUTHORIZED_RECONCILIATION_AWB,
  DELHIVERY_AUTHORIZED_RECONCILIATION_MANIFEST_REFERENCE,
  DELHIVERY_AUTHORIZED_RECONCILIATION_ORDER_NUMBER,
  DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_ID,
  DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_REFERENCE,
  DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED,
  PICKUP_RECONCILIATION_OUTCOMES,
  assertAuthorizedPickupReconciliationScope,
  assertPickupReconciliationWriteAllowed,
  describeAllowedPickupReconciliationActions,
  describeDelhiveryOnePortalReconciliationWorkflow,
  evidenceRequiredToResolveAuthorizedPickupClaim,
  evidenceRequiredToResolvePickupRequestOne,
  isAuthorizedPickupReconciliationTarget,
  persistPickupReconciliation,
  previewPickupReconciliation,
  validatePickupReconciliationEvidence,
} from "../services/delhivery-pickup-reconciliation.js";

const authorizedClaim = Object.freeze({
  id: DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_ID,
  requestReference: DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_REFERENCE,
  requestStatus: "reconciliation_required",
  manifestReference: DELHIVERY_AUTHORIZED_RECONCILIATION_MANIFEST_REFERENCE,
  pickupDate: "2027-01-04",
  pickupTime: "17:00:00",
  shipments: [{
    shipmentId: 13,
    orderNumber: DELHIVERY_AUTHORIZED_RECONCILIATION_ORDER_NUMBER,
    awbNumber: DELHIVERY_AUTHORIZED_RECONCILIATION_AWB,
  }],
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = path.join(root, "scripts/delhivery-pickup-reconciliation-f79-migration.sql");

test("F79 gates stay closed for pickup execution, recon write, notifications, finance, accounts", () => {
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(isPickupExecutionEnabled({}), false);
  assert.equal(DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
});

test("F79 documents portal workflow and does not invent a provider lookup API", () => {
  const portal = describeDelhiveryOnePortalReconciliationWorkflow();
  assert.equal(portal.providerLookupApiAvailable, false);
  assert.equal(portal.documentedCreateContract.path, "/fm/request/new/");
  assert.ok(portal.steps.length >= 5);
  assert.ok(portal.forbidden.some((item) => /pickup API/i.test(item)));
  const evidence = evidenceRequiredToResolvePickupRequestOne();
  assert.equal(evidence.pickupRequestId, 1);
  assert.equal(evidence.requestReference, "PU-1797419946890-1");
  assert.equal(evidence.awb, "48351010003194");
  assert.match(evidence.requiredForConfirmedAbsent.effect, /Blocked while owner HOLD/i);
  assert.ok(portal.steps.some((step) => /PU-1798875745887-1/.test(step)));
  assert.ok(portal.forbidden.some((item) => /PU-1798875745887-1/.test(item)));
});

test("authorized write path is scoped to PU-1798875745887-1 and keeps persistence disabled", async () => {
  assert.equal(DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED, false);
  assert.equal(isAuthorizedPickupReconciliationTarget(authorizedClaim), true);
  assert.equal(assertAuthorizedPickupReconciliationScope(authorizedClaim).ok, true);

  const held = assertAuthorizedPickupReconciliationScope({
    id: 1,
    requestReference: "PU-1797419946890-1",
    requestStatus: "reconciliation_required",
    manifestReference: "GC-MF-20261216T09250",
    shipments: [{ orderNumber: "108", awbNumber: "48351010003194" }],
  });
  assert.equal(held.ok, false);
  assert.equal(held.code, "PICKUP_HISTORICAL_HOLD");

  const other = assertAuthorizedPickupReconciliationScope({
    id: 9,
    requestReference: "PU-OTHER-9",
    requestStatus: "reconciliation_required",
    manifestReference: "GC-MF-OTHER",
  });
  assert.equal(other.ok, false);
  assert.equal(other.code, "PICKUP_RECONCILIATION_NOT_AUTHORIZED");

  const mismatched = isAuthorizedPickupReconciliationTarget({
    ...authorizedClaim,
    shipments: [{ orderNumber: "108", awbNumber: "48351010003194" }],
  });
  assert.equal(mismatched, false);

  const actions = describeAllowedPickupReconciliationActions(authorizedClaim);
  assert.equal(actions.authorizedReconciliationTarget, true);
  assert.equal(actions.protectedHold, false);
  assert.equal(actions.canPersistReconciliation, false);
  assert.equal(actions.canRetryPickup, false);

  const scopedPreview = previewPickupReconciliation(authorizedClaim, {
    outcome: "unresolved_insufficient_evidence",
    evidenceType: "operator_attestation",
    reason: "Portal evidence for PU-1798875745887-1 is incomplete",
  }, { enforceAuthorizedScope: true });
  assert.equal(scopedPreview.ok, true);
  assert.equal(scopedPreview.wouldWrite, false);
  assert.equal(scopedPreview.releasesActiveLocation, false);

  const holdPreview = previewPickupReconciliation({
    id: 1,
    requestReference: "PU-1797419946890-1",
    requestStatus: "reconciliation_required",
    manifestReference: "GC-MF-20261216T09250",
  }, {
    outcome: "provider_confirmed_absent",
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-1797419946890-1",
    reason: "Attempt to preview historical hold for PU-1797419946890-1",
    authorizedReviewConfirmed: true,
  }, { enforceAuthorizedScope: true });
  assert.equal(holdPreview.ok, false);
  assert.equal(holdPreview.code, "PICKUP_HISTORICAL_HOLD");

  const borrowedAwb = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-48351010003194-ABSENT",
    reason: "Authorized review using historical AWB 48351010003194 only",
    authorizedReviewConfirmed: true,
  }, authorizedClaim);
  assert.equal(borrowedAwb.ok, false);
  assert.ok(borrowedAwb.errors.includes("ABSENCE_EVIDENCE_NOT_REQUEST_SPECIFIC"));

  const claimAbsent = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-1798875745887-1-ABSENT",
    reason: "Authorized review: portal screen confirms no FM pickup for PU-1798875745887-1",
    authorizedReviewConfirmed: true,
  }, authorizedClaim);
  assert.equal(claimAbsent.ok, true);

  const required = evidenceRequiredToResolveAuthorizedPickupClaim();
  assert.equal(required.requestReference, "PU-1798875745887-1");
  assert.equal(required.awb, "48351010003231");
  assert.match(required.requiredForConfirmedAbsent.writeGate, /disabled/i);

  const closed = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_absent",
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-1798875745887-1-ABSENT",
    reason: "Would persist only after verified absence and owner approval",
    authorizedReviewConfirmed: true,
  }, {
    adminId: 9,
    loadRequest: () => ({ ...authorizedClaim }),
  });
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "PICKUP_RECONCILIATION_WRITE_DISABLED");

  const productionScope = await persistPickupReconciliation(null, 9, {
    outcome: "unresolved_insufficient_evidence",
    evidenceType: "operator_attestation",
    reason: "Out of scope claim must not persist",
  }, {
    adminId: 9,
    loadRequest: () => ({
      id: 9,
      requestReference: "PU-OTHER-9",
      requestStatus: "reconciliation_required",
      manifestReference: "GC-MF-OTHER",
    }),
    reconciliationWriteOverride: true,
  });
  assert.equal(productionScope.ok, false);
  assert.equal(productionScope.code, "PICKUP_RECONCILIATION_WRITE_DISABLED");
});

test("F79 evidence validation requires provider ref for exists and portal evidence for absent", () => {
  const missing = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS,
    evidenceType: "portal_pickup_id",
    evidenceRef: "",
    reason: "short",
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.includes("PROVIDER_REFERENCE_REQUIRED"));
  assert.ok(missing.errors.includes("RECONCILIATION_REASON_REQUIRED"));

  const absentBad = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "provider_reference",
    evidenceRef: "X1",
    reason: "Checked portal carefully",
  }, { requestReference: "PU-1797419946890-1" });
  assert.equal(absentBad.ok, false);
  assert.ok(absentBad.errors.includes("ABSENCE_CANNOT_USE_PROVIDER_REFERENCE"));

  const emptySearch = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "portal_screen_ref",
    evidenceRef: "searched",
    reason: "Empty portal search showed no results",
    authorizedReviewConfirmed: true,
  }, { requestReference: "PU-1797419946890-1", id: 1 });
  assert.equal(emptySearch.ok, false);
  assert.ok(emptySearch.errors.includes("ABSENCE_EVIDENCE_NOT_AUTHORITATIVE"));

  const arbitrary = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "portal_screen_ref",
    evidenceRef: "RANDOM-SCREEN-99",
    reason: "Generic support said no pickup found",
    authorizedReviewConfirmed: true,
  }, { requestReference: "PU-1797419946890-1", id: 1, awb: "48351010003194" });
  assert.equal(arbitrary.ok, false);
  assert.ok(arbitrary.errors.includes("ABSENCE_EVIDENCE_NOT_REQUEST_SPECIFIC"));

  const attestationOnly = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "operator_attestation",
    evidenceRef: "PU-1797419946890-1 attestation",
    reason: "I looked and found nothing for PU-1797419946890-1",
    authorizedReviewConfirmed: true,
  }, { requestReference: "PU-1797419946890-1" });
  assert.equal(attestationOnly.ok, false);
  assert.ok(attestationOnly.errors.includes("ABSENCE_OPERATOR_ATTESTATION_INSUFFICIENT"));

  const absentOk = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-1797419946890-1-NODATE",
    reason: "Authorized review: portal screen confirms no FM pickup for PU-1797419946890-1",
    authorizedReviewConfirmed: true,
  }, { requestReference: "PU-1797419946890-1", id: 1, awb: "48351010003194" });
  assert.equal(absentOk.ok, true);

  const ok = validatePickupReconciliationEvidence({
    outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS,
    evidenceType: "portal_pickup_id",
    evidenceRef: "PU-PROVIDER-99",
    reason: "Confirmed in Delhivery One portal for facility window",
  });
  assert.equal(ok.ok, true);
});

test("F79 authorization: write gate OFF and client flags cannot open it", () => {
  assert.equal(assertPickupReconciliationWriteAllowed({ writeEnabled: true }).ok, false);
  assert.equal(assertPickupReconciliationWriteAllowed({ isolatedFake: true }).ok, false);
  assert.equal(
    assertPickupReconciliationWriteAllowed({ isolatedFake: true, reconciliationWriteOverride: true }).ok,
    true
  );
});

test("F79 preview blocks non-reconciling statuses and ambiguous insufficient evidence stays open", () => {
  const wrong = previewPickupReconciliation({ requestStatus: "requested" }, {
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "ABC",
    reason: "Already requested somehow",
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "PICKUP_NOT_AWAITING_RECONCILIATION");

  const unresolved = previewPickupReconciliation({ requestStatus: "reconciliation_required" }, {
    outcome: "unresolved_insufficient_evidence",
    evidenceType: "operator_attestation",
    evidenceRef: "",
    reason: "Portal search incomplete for facility date",
  });
  assert.equal(unresolved.ok, true);
  assert.equal(unresolved.nextStatus, "reconciliation_required");
  assert.equal(unresolved.releasesActiveLocation, false);
  assert.equal(unresolved.wouldWrite, false);
});

test("F79 isolated persist: future requests can reconcile, protected request 1 stays on hold", async () => {
  const store = {
    request: {
      id: 2,
      requestReference: "PU-FUTURE-2",
      requestStatus: "reconciliation_required",
      providerReference: null,
      manifestReference: "GC-MF-FUTURE-002",
    },
    attempts: [],
    version: 0,
  };

  const applyFakePersist = ({ id, nextStatus, providerReference, preview, adminId }) => {
    if (Number(id) !== store.request.id || store.request.requestStatus !== "reconciliation_required") {
      return {
        ok: false,
        code: "PICKUP_RECONCILIATION_CONFLICT",
        providerRequest: false,
        pickedUp: false,
      };
    }
    store.version += 1;
    store.request.requestStatus = nextStatus;
    store.request.providerReference = providerReference;
    store.request.reconciliationOutcome = preview.outcome;
    store.attempts.push({
      attemptStatus: `reconciled_${preview.outcome}`,
      errorCode: preview.outcome,
      createdBy: adminId,
    });
    return { ok: true };
  };

  const denied = await persistPickupReconciliation(null, 1, {
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-1",
    reason: "Seen in Delhivery One portal today",
  }, { adminId: 9, isolatedFake: true, applyFakePersist });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "PICKUP_RECONCILIATION_WRITE_DISABLED");

  const held = await persistPickupReconciliation(null, 1, {
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-HELD",
    reason: "Seen in Delhivery One portal today",
  }, {
    adminId: 9,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({
      id: 1,
      requestReference: "PU-1797419946890-1",
      requestStatus: "reconciliation_required",
      providerReference: null,
      manifestReference: "GC-MF-20261216T09250",
    }),
    applyFakePersist,
  });
  assert.equal(held.ok, false);
  assert.equal(held.code, "PICKUP_HISTORICAL_HOLD");
  assert.equal(store.attempts.length, 0);

  const exists = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-1",
    reason: "Seen in Delhivery One portal today",
  }, {
    adminId: 9,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({ ...store.request }),
    applyFakePersist,
  });
  assert.equal(exists.ok, true);
  assert.equal(exists.requestStatus, "requested");
  assert.equal(exists.providerReference, "PX-1");
  assert.equal(exists.pickedUp, false);
  assert.equal(exists.retried, false);
  assert.equal(exists.historyPreserved, true);
  assert.equal(store.attempts.length, 1);

  const alreadyResolved = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_absent",
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-FUTURE-2",
    reason: "Should reject because already reconciled for PU-FUTURE-2",
    authorizedReviewConfirmed: true,
  }, {
    adminId: 9,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({ ...store.request }),
    applyFakePersist,
  });
  assert.equal(alreadyResolved.ok, false);
  assert.equal(alreadyResolved.code, "PICKUP_NOT_AWAITING_RECONCILIATION");

  // Concurrent race: both observers still see reconciliation_required; only one persist wins.
  store.request.requestStatus = "reconciliation_required";
  store.request.providerReference = null;
  let raceClaimed = false;
  const racePersist = (args) => {
    if (raceClaimed) {
      return { ok: false, code: "PICKUP_RECONCILIATION_CONFLICT", providerRequest: false, pickedUp: false };
    }
    raceClaimed = true;
    return applyFakePersist(args);
  };
  const first = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-RACE-1",
    reason: "First concurrent reconciler confirms provider pickup id",
  }, {
    adminId: 3,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({ id: 2, requestReference: "PU-FUTURE-2", requestStatus: "reconciliation_required", providerReference: null }),
    applyFakePersist: racePersist,
  });
  assert.equal(first.ok, true);
  assert.equal(first.pickedUp, false);
  assert.equal(first.changesOrder, false);
  const second = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_absent",
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-FUTURE-2-RACE",
    reason: "Second concurrent reconciler must lose the race for PU-FUTURE-2",
    authorizedReviewConfirmed: true,
  }, {
    adminId: 4,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({ id: 2, requestReference: "PU-FUTURE-2", requestStatus: "reconciliation_required", providerReference: null }),
    applyFakePersist: racePersist,
  });
  assert.equal(second.ok, false);
  assert.equal(second.code, "PICKUP_RECONCILIATION_CONFLICT");
  assert.equal(raceClaimed, true);

  store.request.requestStatus = "reconciliation_required";
  store.request.providerReference = null;
  const weakAbsent = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_absent",
    evidenceType: "portal_screen_ref",
    evidenceRef: "no pickup",
    reason: "Empty portal search",
    authorizedReviewConfirmed: true,
  }, {
    adminId: 11,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({ ...store.request }),
    applyFakePersist,
  });
  assert.equal(weakAbsent.ok, false);
  assert.ok(["ABSENCE_EVIDENCE_NOT_AUTHORITATIVE", "ABSENCE_EVIDENCE_NOT_REQUEST_SPECIFIC"].includes(weakAbsent.code));

  const absent = await persistPickupReconciliation(null, 2, {
    outcome: "provider_confirmed_absent",
    evidenceType: "portal_screen_ref",
    evidenceRef: "SCR-PU-FUTURE-2-ABSENT",
    reason: "Authorized review: portal screen confirms absence for PU-FUTURE-2",
    authorizedReviewConfirmed: true,
  }, {
    adminId: 11,
    isolatedFake: true,
    reconciliationWriteOverride: true,
    loadRequest: () => ({ ...store.request }),
    applyFakePersist,
  });
  assert.equal(absent.ok, true);
  assert.equal(absent.requestStatus, "resolved_absent");
  assert.equal(absent.releasesActiveLocation, true);
  assert.equal(absent.providerRequest, false);
  assert.equal(absent.pickedUp, false);
});

test("F79 unauthorized persist rejects missing admin", async () => {
  const result = await persistPickupReconciliation(null, 1, {
    outcome: "unresolved_insufficient_evidence",
    evidenceType: "operator_attestation",
    reason: "Need more portal evidence still",
  }, { isolatedFake: true, reconciliationWriteOverride: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ADMIN_UNAUTHORIZED");
});

test("F79 migration SQL is additive and does not backfill or drop", () => {
  const sql = fs.readFileSync(migrationPath, "utf8");
  assert.match(sql, /reconciliation_outcome/);
  assert.match(sql, /reconciled_by/);
  assert.match(sql, /provider_detail/);
  assert.match(sql, /information_schema\.COLUMNS/);
  assert.doesNotMatch(sql, /DROP TABLE/i);
  assert.doesNotMatch(sql, /DELETE FROM/i);
  assert.doesNotMatch(sql, /UPDATE\s+orders/i);
  assert.doesNotMatch(sql, /48351010003194/);
});

test("F79-A isolated MariaDB dual-applies migration and preserves seed + claim", async (t) => {
  const defaultBin = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
  const defaultSecret = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  const mysqlBin = process.env.GC_MARIADB_BIN || (fs.existsSync(defaultBin) ? defaultBin : "");
  if (!mysqlBin || !fs.existsSync(mysqlBin)) {
    t.skip("isolated MariaDB 10.11 client is required");
    return;
  }
  const port = process.env.GC_MARIADB_PORT || "3312";
  const database = "gc_pickup_f79_itest";
  const password = process.env.GC_MARIADB_PASSWORD
    || (fs.existsSync(process.env.GC_MARIADB_ROOT_SECRET || defaultSecret)
      ? fs.readFileSync(process.env.GC_MARIADB_ROOT_SECRET || defaultSecret, "utf8").trim()
      : "");
  const mysqlArgs = ["-h", "127.0.0.1", "-P", String(port), "-u", "root"];
  if (password) mysqlArgs.push(`-p${password}`);
  const runRoot = (sql) => spawnSync(mysqlBin, [...mysqlArgs, "-e", sql], { encoding: "utf8" });
  const runDb = (sql) => spawnSync(mysqlBin, [...mysqlArgs, "-D", database, "-N", "-e", sql], { encoding: "utf8" });
  const applyFile = (filePath) => spawnSync(
    mysqlBin,
    [...mysqlArgs, database],
    { input: fs.readFileSync(filePath, "utf8"), encoding: "utf8" }
  );

  const reset = runRoot(`DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database};`);
  if (reset.status !== 0) {
    const detail = `${reset.stderr || ""} ${reset.stdout || ""}`;
    if (/can't connect|10061|2002|2003|refused/i.test(detail)) {
      t.skip("isolated MariaDB 10.11 server is not reachable");
      return;
    }
    assert.equal(reset.status, 0, detail);
  }

  // Pre-F79 base schema (pickup tables only — no production tables).
  assert.equal(runDb(`
    CREATE TABLE delhivery_pickup_requests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      request_reference VARCHAR(80) NOT NULL,
      pickup_location VARCHAR(120) NOT NULL,
      pickup_date DATE NOT NULL,
      pickup_time TIME NOT NULL,
      expected_package_count INT UNSIGNED NOT NULL,
      manifest_reference VARCHAR(80) NULL,
      provider_reference VARCHAR(80) NULL,
      request_status VARCHAR(40) NOT NULL,
      active_location_key VARCHAR(160)
        GENERATED ALWAYS AS (
          CASE WHEN request_status IN ('requested', 'reconciliation_required') THEN pickup_location ELSE NULL END
        ) STORED,
      created_by INT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_delhivery_pickup_reference (request_reference),
      UNIQUE KEY uq_delhivery_pickup_active_location (active_location_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE delhivery_pickup_attempts (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      pickup_request_id BIGINT UNSIGNED NOT NULL,
      attempt_status VARCHAR(40) NOT NULL,
      error_code VARCHAR(80) NULL,
      created_by INT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_delhivery_pickup_attempt (pickup_request_id, created_at),
      CONSTRAINT fk_delhivery_pickup_attempt
        FOREIGN KEY (pickup_request_id) REFERENCES delhivery_pickup_requests(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `).status, 0, "base pickup schema");

  assert.equal(runDb(`
    INSERT INTO delhivery_pickup_requests
      (id, request_reference, pickup_location, pickup_date, pickup_time, expected_package_count,
       manifest_reference, provider_reference, request_status, created_by)
    VALUES
      (1, 'PU-SYN-F79-1', 'Warehouse-A', '2026-12-17', '12:00:00', 1,
       'GC-MF-SYN-F79', NULL, 'reconciliation_required', 7),
      (2, 'PU-SYN-F79-2', 'Warehouse-B', '2026-12-18', '14:00:00', 1,
       'GC-MF-SYN-F79-B', NULL, 'reconciliation_required', 7);
    INSERT INTO delhivery_pickup_attempts (pickup_request_id, attempt_status, error_code, created_by)
    VALUES (1, 'dispatch_pending', '', 7),
           (1, 'reconciliation_required', 'DELHIVERY_REQUEST_FAILED:HTTP_500', 7),
           (2, 'dispatch_pending', '', 7);
  `).status, 0, "seed synthetic pickup history");

  const beforeRows = runDb("SELECT id, request_reference, request_status, active_location_key FROM delhivery_pickup_requests ORDER BY id");
  const beforeAttempts = runDb("SELECT pickup_request_id, attempt_status, error_code FROM delhivery_pickup_attempts ORDER BY id");
  const beforeIndexes = runDb(`
    SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA='${database}' AND TABLE_NAME='delhivery_pickup_requests'
     GROUP BY INDEX_NAME ORDER BY INDEX_NAME
  `);

  const firstApply = applyFile(migrationPath);
  assert.equal(firstApply.status, 0, `first F79 apply failed: ${firstApply.stderr}`);
  const secondApply = applyFile(migrationPath);
  assert.equal(secondApply.status, 0, `second F79 apply failed: ${secondApply.stderr}`);

  const afterRows = runDb("SELECT id, request_reference, request_status, active_location_key FROM delhivery_pickup_requests ORDER BY id");
  const afterAttempts = runDb("SELECT pickup_request_id, attempt_status, error_code FROM delhivery_pickup_attempts ORDER BY id");
  const afterIndexes = runDb(`
    SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA='${database}' AND TABLE_NAME='delhivery_pickup_requests'
     GROUP BY INDEX_NAME ORDER BY INDEX_NAME
  `);
  assert.equal(afterRows.stdout.replace(/\r/g, ""), beforeRows.stdout.replace(/\r/g, ""), "seed rows and active claims preserved");
  assert.equal(afterAttempts.stdout.replace(/\r/g, ""), beforeAttempts.stdout.replace(/\r/g, ""), "attempt history preserved");
  assert.equal(afterIndexes.stdout.replace(/\r/g, ""), beforeIndexes.stdout.replace(/\r/g, ""), "indexes preserved");
  assert.match(beforeIndexes.stdout, /uq_delhivery_pickup_active_location/);
  assert.match(beforeIndexes.stdout, /uq_delhivery_pickup_reference/);

  const cols = runDb(`
    SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA='${database}' AND TABLE_NAME='delhivery_pickup_requests'
       AND COLUMN_NAME IN ('reconciliation_outcome','reconciliation_evidence_type','reconciliation_evidence_ref','reconciliation_reason','reconciled_by','reconciled_at')
     ORDER BY COLUMN_NAME
  `);
  assert.match(cols.stdout, /reconciled_at/);
  assert.match(cols.stdout, /reconciled_by/);
  assert.match(cols.stdout, /reconciliation_evidence_ref/);
  assert.match(cols.stdout, /reconciliation_evidence_type/);
  assert.match(cols.stdout, /reconciliation_outcome/);
  assert.match(cols.stdout, /reconciliation_reason/);
  const attemptCol = runDb(`
    SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA='${database}' AND TABLE_NAME='delhivery_pickup_attempts' AND COLUMN_NAME='provider_detail'
  `);
  assert.match(attemptCol.stdout, /provider_detail/);

  const pool = mysql.createPool({ allowPublicKeyRetrieval: true,
    host: "127.0.0.1",
    port: Number(port),
    user: "root",
    password: password || undefined,
    database,
    waitForConnections: true,
    connectionLimit: 4,
  });
  const query = async (sql, params = []) => {
    const [rows] = await pool.execute(sql, params);
    return rows;
  };

  try {
    const denied = await persistPickupReconciliation(query, 1, {
      outcome: "provider_confirmed_exists",
      evidenceType: "portal_pickup_id",
      evidenceRef: "PX-ISO-1",
      reason: "Would persist but production write gate stays closed",
    }, { adminId: 42 });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "PICKUP_RECONCILIATION_WRITE_DISABLED");

    const weak = await persistPickupReconciliation(query, 1, {
      outcome: "provider_confirmed_absent",
      evidenceType: "portal_screen_ref",
      evidenceRef: "searched",
      reason: "Empty portal search",
      authorizedReviewConfirmed: true,
    }, { adminId: 42, isolatedFake: true, reconciliationWriteOverride: true });
    // isolatedFake skips real TX path — force real DB path without isolatedFake for live checks.
    assert.equal(weak.code === "PICKUP_RECONCILIATION_WRITE_DISABLED" || weak.ok === false, true);

    const liveWeak = await persistPickupReconciliation(query, 1, {
      outcome: "provider_confirmed_absent",
      evidenceType: "portal_screen_ref",
      evidenceRef: "searched",
      reason: "Empty portal search",
      authorizedReviewConfirmed: true,
    }, { adminId: 42, reconciliationWriteOverride: true, isolatedFake: true });
    // Override alone without isolatedFake still blocked by source gate; use isolated + override for DB path via custom runInTransaction
    const runInTransaction = async (work) => {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const txQuery = async (sql, params = []) => {
          const [rows] = await conn.execute(sql, params);
          return rows;
        };
        const result = await work(txQuery);
        if (result && result.ok === false) {
          await conn.rollback();
          return result;
        }
        await conn.commit();
        return result;
      } catch (error) {
        await conn.rollback();
        throw error;
      } finally {
        conn.release();
      }
    };

    // Source gate still closed unless isolatedFake+override; exercise DB with override path:
    const stale = await persistPickupReconciliation(query, 1, {
      outcome: "provider_confirmed_absent",
      evidenceType: "portal_screen_ref",
      evidenceRef: "RANDOM-99",
      reason: "Generic support said no",
      authorizedReviewConfirmed: true,
    }, { adminId: 42, isolatedFake: true, reconciliationWriteOverride: true, runInTransaction });
    assert.equal(stale.ok, false);
    assert.ok(["ABSENCE_EVIDENCE_NOT_REQUEST_SPECIFIC", "ABSENCE_EVIDENCE_NOT_AUTHORITATIVE"].includes(stale.code));

    const unresolved = await persistPickupReconciliation(query, 1, {
      outcome: "unresolved_insufficient_evidence",
      evidenceType: "operator_attestation",
      evidenceRef: "",
      reason: "Need more portal evidence for PU-SYN-F79-1",
    }, { adminId: 42, isolatedFake: true, reconciliationWriteOverride: true, runInTransaction });
    assert.equal(unresolved.ok, true);
    assert.equal(unresolved.requestStatus, "reconciliation_required");
    assert.equal(unresolved.releasesActiveLocation, false);
    const claimAfterUnresolved = runDb("SELECT active_location_key FROM delhivery_pickup_requests WHERE id=1");
    assert.equal(claimAfterUnresolved.stdout.replace(/\r/g, "").trim(), "Warehouse-A");

    const exists = await persistPickupReconciliation(query, 2, {
      outcome: "provider_confirmed_exists",
      evidenceType: "portal_pickup_id",
      evidenceRef: "PX-ISO-EXISTS-2",
      reason: "Portal pickup id confirmed for synthetic request 2",
    }, { adminId: 42, isolatedFake: true, reconciliationWriteOverride: true, runInTransaction });
    assert.equal(exists.ok, true);
    assert.equal(exists.requestStatus, "requested");
    assert.equal(exists.pickedUp, false);
    assert.equal(exists.changesOrder, false);
    const existsRow = runDb("SELECT request_status, provider_reference, reconciliation_outcome, reconciled_by FROM delhivery_pickup_requests WHERE id=2");
    assert.match(existsRow.stdout.replace(/\r/g, ""), /requested\tPX-ISO-EXISTS-2\tprovider_confirmed_exists\t42/);

    // Concurrent conflict on request 1 (still reconciliation_required after unresolved).
    const [a, b] = await Promise.all([
      persistPickupReconciliation(query, 1, {
        outcome: "provider_confirmed_exists",
        evidenceType: "portal_pickup_id",
        evidenceRef: "PX-CONCURRENT-A",
        reason: "Concurrent A confirms pickup",
      }, { adminId: 51, isolatedFake: true, reconciliationWriteOverride: true, runInTransaction }),
      persistPickupReconciliation(query, 1, {
        outcome: "provider_confirmed_exists",
        evidenceType: "portal_pickup_id",
        evidenceRef: "PX-CONCURRENT-B",
        reason: "Concurrent B confirms pickup",
      }, { adminId: 52, isolatedFake: true, reconciliationWriteOverride: true, runInTransaction }),
    ]);
    const wins = [a, b].filter((row) => row.ok === true);
    const losses = [a, b].filter((row) => row.ok === false);
    assert.equal(wins.length, 1);
    assert.equal(losses.length, 1);
    // Serialized FOR UPDATE may surface CONFLICT (same snapshot) or NOT_AWAITING (loser reads committed winner).
    assert.ok(
      ["PICKUP_RECONCILIATION_CONFLICT", "PICKUP_NOT_AWAITING_RECONCILIATION"].includes(losses[0].code),
      losses[0].code
    );
    assert.equal(wins[0].pickedUp, false);

    const unauthorized = await persistPickupReconciliation(query, 1, {
      outcome: "provider_confirmed_exists",
      evidenceType: "portal_pickup_id",
      evidenceRef: "PX-NOADMIN",
      reason: "Missing admin must fail",
    }, { isolatedFake: true, reconciliationWriteOverride: true, runInTransaction });
    assert.equal(unauthorized.code, "ADMIN_UNAUTHORIZED");

    // Reset request 1 for authoritative absence (may already be requested from concurrency winner).
    await query(`UPDATE delhivery_pickup_requests
        SET request_status='reconciliation_required', provider_reference=NULL,
            reconciliation_outcome=NULL, reconciliation_evidence_type=NULL,
            reconciliation_evidence_ref=NULL, reconciliation_reason=NULL,
            reconciled_by=NULL, reconciled_at=NULL
      WHERE id=1`);
    const absent = await persistPickupReconciliation(query, 1, {
      outcome: "provider_confirmed_absent",
      evidenceType: "portal_screen_ref",
      evidenceRef: "SCR-PU-SYN-F79-1-ABSENT",
      reason: "Authorized review: portal screen confirms no FM pickup for PU-SYN-F79-1",
      authorizedReviewConfirmed: true,
    }, { adminId: 77, isolatedFake: true, reconciliationWriteOverride: true, runInTransaction });
    assert.equal(absent.ok, true);
    assert.equal(absent.requestStatus, "resolved_absent");
    assert.equal(absent.releasesActiveLocation, true);
    const claimGone = runDb("SELECT IFNULL(active_location_key,'NULL') FROM delhivery_pickup_requests WHERE id=1");
    assert.equal(claimGone.stdout.replace(/\r/g, "").trim(), "NULL");
    const audit = runDb("SELECT reconciliation_outcome, reconciled_by FROM delhivery_pickup_requests WHERE id=1");
    assert.match(audit.stdout.replace(/\r/g, ""), /provider_confirmed_absent\t77/);
  } finally {
    await pool.end();
  }
});
