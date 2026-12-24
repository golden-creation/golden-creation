/**
 * Step 351A — source-only / injected-mock tests for Packaging Master write service.
 * Does not open MySQL/MariaDB connections.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  canManagePackaging,
  canVerifyPackaging,
  assertCanVerifyPackaging,
  assertNotSelfVerification,
  packagingSelfVerifyAllowed,
} from "../services/packaging-master-permissions.js";
import {
  assessPackagingActivationReadiness,
  createPackagingMasterWriteService,
} from "../services/packaging-master-write.js";
import { packagingAllowsCheckoutQuote } from "../services/packaging-master.js";
import { resolveServerPackagingAssignment } from "../services/packaging-eligibility.js";

const MEASURER = {
  id: 101,
  name: "Measurer",
  role: "Staff",
  permissions: ["shipping"],
};
const VERIFIER = {
  id: 202,
  name: "Verifier",
  role: "Staff",
  permissions: ["packaging_verify"],
};
const MANAGER_VERIFIER = {
  id: 303,
  name: "Both",
  role: "Staff",
  permissions: ["shipping", "packaging_verify"],
};

function createFakeDb(seed = {}) {
  const state = {
    packaging: new Map(seed.packaging || []),
    eligibility: [...(seed.eligibility || [])],
    history: [...(seed.history || [])],
    audit: [...(seed.audit || [])],
    products: new Map(seed.products || [[9101, { id: 9101 }], [9102, { id: 9102 }]]),
    variants: new Map(
      seed.variants || [
        [9201, { id: 9201, product_id: 9101 }],
        [9202, { id: 9202, product_id: 9102 }],
      ]
    ),
    nextEligibilityId: 1,
    nextHistoryId: 1,
    nextAuditId: 1,
    failAudit: false,
    failAfterMasterWrite: false,
    statements: [],
  };

  for (const row of state.eligibility) {
    state.nextEligibilityId = Math.max(state.nextEligibilityId, Number(row.id || 0) + 1);
  }

  function clonePackaging(row) {
    return row ? { ...row } : null;
  }

  function queryFor(bucket) {
    return async (sql, params = []) => {
      const text = String(sql).replace(/\s+/g, " ").trim();
      bucket.statements.push({ sql: text, params });

      if (/^SELECT id, name, inner_length/i.test(text) && /FROM packaging_master/i.test(text)) {
        const id = String(params[0] || "").toUpperCase();
        const row = bucket.packaging.get(id);
        return row ? [clonePackaging(row)] : [];
      }

      if (/^SELECT id, status, measurement_status FROM packaging_master/i.test(text)) {
        const id = String(params[0] || "").toUpperCase();
        const row = bucket.packaging.get(id);
        return row
          ? [{ id: row.id, status: row.status, measurement_status: row.measurement_status }]
          : [];
      }

      if (/^SELECT id FROM products/i.test(text)) {
        const id = Number(params[0]);
        return bucket.products.has(id) ? [{ id }] : [];
      }

      if (/^SELECT id, product_id FROM product_variants/i.test(text)) {
        const id = Number(params[0]);
        const row = bucket.variants.get(id);
        return row ? [{ id: row.id, product_id: row.product_id }] : [];
      }

      if (/FROM packaging_sku_eligibility/i.test(text) && /WHERE product_id/i.test(text)) {
        const productId = Number(params[0]);
        const packagingId = String(params[1] || "").toUpperCase();
        const variantKey = Number(params[2]);
        const hit = bucket.eligibility.find(
          (row) =>
            Number(row.product_id) === productId &&
            String(row.packaging_id).toUpperCase() === packagingId &&
            Number(row.variant_id || 0) === variantKey
        );
        return hit ? [{ ...hit }] : [];
      }

      if (/FROM packaging_sku_eligibility WHERE id =/i.test(text)) {
        const id = Number(params[0]);
        const hit = bucket.eligibility.find((row) => Number(row.id) === id);
        return hit ? [{ ...hit }] : [];
      }

      if (/FROM packaging_measurement_history/i.test(text)) {
        const packagingId = String(params[0] || "").toUpperCase();
        return bucket.history
          .filter((row) => row.packaging_id === packagingId)
          .sort((a, b) => Number(b.measurement_version) - Number(a.measurement_version));
      }

      if (/FROM packaging_audit_log/i.test(text)) {
        const packagingId = String(params[0] || "").toUpperCase();
        return bucket.audit
          .filter((row) => row.packaging_id === packagingId)
          .sort((a, b) => Number(b.id) - Number(a.id));
      }

      if (/^INSERT INTO packaging_master/i.test(text)) {
        const [
          id,
          name,
          inner_length,
          inner_width,
          inner_height,
          outer_length,
          outer_width,
          outer_height,
          empty_weight,
          dimension_unit,
          weight_unit,
          measurement_status,
          notes,
          created_by,
          updated_by,
        ] = params;
        const row = {
          id: String(id).toUpperCase(),
          name,
          inner_length,
          inner_width,
          inner_height,
          outer_length,
          outer_width,
          outer_height,
          empty_weight,
          dimension_unit,
          weight_unit,
          status: "inactive",
          measurement_status,
          measurement_version: 1,
          row_version: 1,
          notes,
          created_by,
          updated_by,
          verified_by: null,
          verified_at: null,
          created_at: "now",
          updated_at: "now",
        };
        if (bucket.packaging.has(row.id)) throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
        bucket.packaging.set(row.id, row);
        return { affectedRows: 1, insertId: 0 };
      }

      if (/^UPDATE packaging_master/i.test(text)) {
        const id = String(params[params.length - 2] || params[params.length - 3] || "").toUpperCase();
        // Find id + row_version at end of params — patterns vary; parse WHERE values from end.
        let packagingId;
        let expectedVersion;
        if (/measurement_version = \?$/i.test(text) || /AND measurement_version = \?/i.test(text)) {
          packagingId = String(params[params.length - 3]).toUpperCase();
          expectedVersion = Number(params[params.length - 2]);
        } else {
          packagingId = String(params[params.length - 2]).toUpperCase();
          expectedVersion = Number(params[params.length - 1]);
        }
        const row = bucket.packaging.get(packagingId);
        if (!row || Number(row.row_version) !== expectedVersion) {
          return { affectedRows: 0 };
        }

        if (/SET status = \?/i.test(text)) {
          row.status = params[0];
          row.updated_by = params[1];
        } else if (/measurement_status = 'verified'/i.test(text)) {
          row.measurement_status = "verified";
          row.verified_by = params[0];
          row.verified_at = "now";
          row.updated_by = params[1];
        } else if (/measurement_status = 'unverified'/i.test(text) && /measurement_version = \?/i.test(text) && /verified_by = NULL/i.test(text) && params.length <= 4) {
          // revokeVerification
          row.measurement_status = "unverified";
          row.measurement_version = params[0];
          row.verified_by = null;
          row.verified_at = null;
          row.updated_by = params[1];
        } else if (/packaging\.measure|inner_length = \?, inner_width = \?, inner_height = \?/i.test(text) || /SET inner_length = \?/i.test(text)) {
          if (/measurement_status = 'unverified'/i.test(text) && params.length >= 12) {
            // submitMeasurements
            Object.assign(row, {
              inner_length: params[0],
              inner_width: params[1],
              inner_height: params[2],
              outer_length: params[3],
              outer_width: params[4],
              outer_height: params[5],
              empty_weight: params[6],
              dimension_unit: params[7],
              weight_unit: params[8],
              measurement_status: "unverified",
              measurement_version: params[9],
              updated_by: params[10],
              verified_by: null,
              verified_at: null,
            });
          } else {
            // updateUnverifiedPackaging
            Object.assign(row, {
              name: params[0],
              notes: params[1],
              inner_length: params[2],
              inner_width: params[3],
              inner_height: params[4],
              outer_length: params[5],
              outer_width: params[6],
              outer_height: params[7],
              empty_weight: params[8],
              dimension_unit: params[9],
              weight_unit: params[10],
              measurement_status: params[11],
              measurement_version: params[12],
              updated_by: params[13],
              verified_by: null,
              verified_at: null,
            });
          }
        }

        row.row_version = Number(row.row_version) + 1;
        row.updated_at = "now";
        if (bucket.failAfterMasterWrite) {
          throw new Error("simulated post-master failure");
        }
        return { affectedRows: 1 };
      }

      if (/^INSERT INTO packaging_measurement_history/i.test(text)) {
        bucket.history.push({
          id: bucket.nextHistoryId++,
          packaging_id: String(params[0]).toUpperCase(),
          measurement_version: params[1],
          previous_measurement_version: params[2],
          action: params[3],
          measurement_status: params[13],
          actor_admin_id: params[24],
          actor_name: params[25],
          created_at: "now",
        });
        return { affectedRows: 1, insertId: bucket.nextHistoryId - 1 };
      }

      if (/^INSERT INTO packaging_audit_log/i.test(text)) {
        if (bucket.failAudit) {
          throw Object.assign(new Error("audit trigger/disk failure"), { code: "ER_AUDIT_FAIL" });
        }
        bucket.audit.push({
          id: bucket.nextAuditId++,
          actor_admin_id: params[0],
          actor_name: params[1],
          action_name: params[4],
          entity_type: params[5],
          entity_id: params[6],
          packaging_id: params[7],
          before_summary: params[8],
          after_summary: params[9],
          created_at: "now",
        });
        return { affectedRows: 1, insertId: bucket.nextAuditId - 1 };
      }

      if (/^INSERT INTO packaging_sku_eligibility/i.test(text)) {
        const row = {
          id: bucket.nextEligibilityId++,
          product_id: params[0],
          variant_id: params[1],
          packaging_id: String(params[2]).toUpperCase(),
          is_default: params[3],
          status: params[4],
          approved_by: params[5],
          approved_at: params[6] === "active" ? "now" : null,
          notes: params[7],
          created_by: params[8],
          updated_by: params[9],
        };
        bucket.eligibility.push(row);
        return { affectedRows: 1, insertId: row.id };
      }

      if (/^UPDATE packaging_sku_eligibility/i.test(text)) {
        if (/SET status = 'inactive'/i.test(text)) {
          const id = Number(params[1]);
          const row = bucket.eligibility.find((item) => Number(item.id) === id);
          if (!row) return { affectedRows: 0 };
          row.status = "inactive";
          row.is_default = 0;
          row.updated_by = params[0];
          return { affectedRows: 1 };
        }
        const id = Number(params[params.length - 1]);
        const row = bucket.eligibility.find((item) => Number(item.id) === id);
        if (!row) return { affectedRows: 0 };
        row.is_default = params[0];
        row.status = params[1];
        row.notes = params[2];
        row.approved_by = params[3];
        row.updated_by = params[5];
        if (params[4] === "active") row.approved_at = "now";
        return { affectedRows: 1 };
      }

      if (/DELETE|DROP|TRUNCATE/i.test(text)) {
        throw new Error(`unexpected mutating SQL in fake db: ${text}`);
      }

      throw new Error(`unhandled SQL in fake db: ${text}`);
    };
  }

  return {
    state,
    createService(options = {}) {
      const snapshots = [];
      let txChain = Promise.resolve();
      const withTransaction = async (work) => {
        let release;
        const gate = new Promise((resolve) => {
          release = resolve;
        });
        const previous = txChain;
        txChain = previous.then(() => gate);
        await previous;

        const snap = {
          packaging: new Map([...state.packaging.entries()].map(([k, v]) => [k, { ...v }])),
          eligibility: state.eligibility.map((row) => ({ ...row })),
          history: state.history.map((row) => ({ ...row })),
          audit: state.audit.map((row) => ({ ...row })),
          nextEligibilityId: state.nextEligibilityId,
          nextHistoryId: state.nextHistoryId,
          nextAuditId: state.nextAuditId,
        };
        snapshots.push(snap);
        const txBucket = state;
        try {
          const result = await work({ query: queryFor(txBucket) });
          return result;
        } catch (error) {
          state.packaging = snap.packaging;
          state.eligibility = snap.eligibility;
          state.history = snap.history;
          state.audit = snap.audit;
          state.nextEligibilityId = snap.nextEligibilityId;
          state.nextHistoryId = snap.nextHistoryId;
          state.nextAuditId = snap.nextAuditId;
          throw error;
        } finally {
          release();
        }
      };
      return createPackagingMasterWriteService({
        query: queryFor(state),
        withTransaction,
        env: options.env || {},
        policy: options.policy || {},
      });
    },
  };
}

const COMPLETE_DIMS = {
  innerLength: 18,
  innerWidth: 12,
  innerHeight: 8,
  outerLength: 20,
  outerWidth: 15,
  outerHeight: 10,
  emptyWeight: 25,
  dimensionUnit: "cm",
  weightUnit: "g",
};

test("permission helpers separate manage vs verify and default-deny self verify", () => {
  assert.equal(canManagePackaging(MEASURER), true);
  assert.equal(canVerifyPackaging(MEASURER), false);
  assert.equal(canVerifyPackaging(VERIFIER), true);
  assert.equal(packagingSelfVerifyAllowed({}), false);
  assert.equal(packagingSelfVerifyAllowed({ PACKAGING_ALLOW_SELF_VERIFY: "1" }), true);
  assert.throws(
    () =>
      assertNotSelfVerification({
        admin: { ...MANAGER_VERIFIER, id: 101 },
        updatedByAdminId: 101,
        policy: { allowSelfVerify: false },
      }),
    (error) => error.code === "PACKAGING_SELF_VERIFY_DENIED"
  );
});

test("draft creation writes master history and audit in one transaction", async () => {
  const db = createFakeDb();
  const service = db.createService();
  const result = await service.createDraft({
    packaging: { id: "box-351a", name: "Draft 351A" },
    actor: MEASURER,
  });
  assert.equal(result.ok, true);
  assert.equal(result.packaging.id, "BOX-351A");
  assert.equal(result.packaging.status, "inactive");
  assert.equal(result.packaging.measurementStatus, "incomplete");
  assert.equal(result.checkoutEligible, false);
  assert.equal(db.state.history.length, 1);
  assert.equal(db.state.history[0].action, "created");
  assert.equal(db.state.audit[0].action_name, "packaging.create");
});

test("update rejects stale row_version instead of overwriting", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-A", name: "A", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  await service.updateUnverifiedPackaging({
    packagingId: "BOX-A",
    expectedRowVersion: 1,
    patch: { name: "first writer" },
    actor: MEASURER,
  });
  await assert.rejects(
    () =>
      service.updateUnverifiedPackaging({
        packagingId: "BOX-A",
        expectedRowVersion: 1,
        patch: { name: "stale writer" },
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_ROW_VERSION_CONFLICT"
  );
  assert.equal(db.state.packaging.get("BOX-A").name, "first writer");
});

test("separate verifier authorization required", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-V", name: "V", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  const row = db.state.packaging.get("BOX-V");
  // createDraft leaves incomplete if dims passed through createEmpty - wait, createDraft uses assess on draft
  // With COMPLETE_DIMS, measurement should be unverified. Force status via submit path.
  await service.submitMeasurements({
    packagingId: "BOX-V",
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MEASURER,
  });
  const current = db.state.packaging.get("BOX-V");
  await assert.rejects(
    () =>
      service.verifyMeasurements({
        packagingId: "BOX-V",
        expectedRowVersion: current.row_version,
        actor: MEASURER, // shipping only
      }),
    (error) => error.code === "PACKAGING_VERIFY_DENIED"
  );
});

test("self-approval prevention unless policy permits", async () => {
  const db = createFakeDb();
  const denied = db.createService({ policy: { allowSelfVerify: false } });
  await denied.createDraft({
    packaging: { id: "BOX-SELF", name: "Self", ...COMPLETE_DIMS },
    actor: MANAGER_VERIFIER,
  });
  let row = db.state.packaging.get("BOX-SELF");
  await denied.submitMeasurements({
    packagingId: "BOX-SELF",
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MANAGER_VERIFIER,
  });
  row = db.state.packaging.get("BOX-SELF");
  await assert.rejects(
    () =>
      denied.verifyMeasurements({
        packagingId: "BOX-SELF",
        expectedRowVersion: row.row_version,
        actor: MANAGER_VERIFIER,
      }),
    (error) => error.code === "PACKAGING_SELF_VERIFY_DENIED"
  );

  const allowed = db.createService({ policy: { allowSelfVerify: true } });
  const verified = await allowed.verifyMeasurements({
    packagingId: "BOX-SELF",
    expectedRowVersion: row.row_version,
    actor: MANAGER_VERIFIER,
  });
  assert.equal(verified.packaging.measurementStatus, "verified");
});

test("verification and revocation bump safety and invalidate quotes on revoke", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-VR", name: "VR", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  let row = db.state.packaging.get("BOX-VR");
  await service.submitMeasurements({
    packagingId: "BOX-VR",
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MEASURER,
  });
  row = db.state.packaging.get("BOX-VR");
  const verified = await service.verifyMeasurements({
    packagingId: "BOX-VR",
    expectedRowVersion: row.row_version,
    expectedMeasurementVersion: row.measurement_version,
    actor: VERIFIER,
  });
  assert.equal(verified.packaging.measurementStatus, "verified");
  assert.equal(verified.packaging.verifiedBy, 202);

  await service.setPackagingStatus({
    packagingId: "BOX-VR",
    status: "active",
    expectedRowVersion: verified.packaging.rowVersion,
    actor: MEASURER,
  });
  row = db.state.packaging.get("BOX-VR");
  assert.equal(packagingAllowsCheckoutQuote({
    ...COMPLETE_DIMS,
    id: "BOX-VR",
    status: "active",
    measurementStatus: "verified",
    measurementVersion: row.measurement_version,
  }).ok, true);

  const revoked = await service.revokeVerification({
    packagingId: "BOX-VR",
    expectedRowVersion: row.row_version,
    actor: VERIFIER,
  });
  assert.equal(revoked.invalidatesQuotes, true);
  assert.equal(revoked.packaging.measurementStatus, "unverified");
  assert.ok(revoked.packaging.measurementVersion > verified.packaging.measurementVersion);
});

test("measurement version history is appended immutably", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-H", name: "Hist" },
    actor: MEASURER,
  });
  let row = db.state.packaging.get("BOX-H");
  await service.submitMeasurements({
    packagingId: "BOX-H",
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MEASURER,
  });
  row = db.state.packaging.get("BOX-H");
  await service.verifyMeasurements({
    packagingId: "BOX-H",
    expectedRowVersion: row.row_version,
    actor: VERIFIER,
  });
  const history = await service.listMeasurementHistory("BOX-H");
  assert.ok(history.length >= 2);
  assert.ok(history.some((item) => item.action === "created"));
  assert.ok(history.some((item) => item.action === "measured" || item.action === "unverified"));
  // verify is same measurement_version → audit-only (unique history key)
  const audit = await service.listAuditLog("BOX-H");
  assert.ok(audit.some((item) => item.actionName === "packaging.verify"));
});

test("eligibility approval validates variant/product pairing and can revoke", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-E", name: "Elig", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  let row = db.state.packaging.get("BOX-E");
  await service.submitMeasurements({
    packagingId: "BOX-E",
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MEASURER,
  });
  row = db.state.packaging.get("BOX-E");
  await service.verifyMeasurements({
    packagingId: "BOX-E",
    expectedRowVersion: row.row_version,
    actor: VERIFIER,
  });
  row = db.state.packaging.get("BOX-E");
  await service.setPackagingStatus({
    packagingId: "BOX-E",
    status: "active",
    expectedRowVersion: row.row_version,
    actor: MEASURER,
  });

  await assert.rejects(
    () =>
      service.upsertEligibility({
        productId: 9101,
        variantId: 9202, // belongs to 9102
        packagingId: "BOX-E",
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_VARIANT_PRODUCT_MISMATCH"
  );

  const approved = await service.upsertEligibility({
    productId: 9101,
    variantId: 9201,
    packagingId: "BOX-E",
    isDefault: true,
    status: "active",
    actor: MEASURER,
  });
  assert.equal(approved.eligibility.status, "active");
  assert.equal(approved.invalidatesQuotes, true);

  const revoked = await service.deactivateEligibility({
    eligibilityId: approved.eligibility.id,
    actor: MEASURER,
  });
  assert.equal(revoked.eligibility.status, "inactive");
});

test("transaction rolls back master write when later step fails", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-RB", name: "Rollback" },
    actor: MEASURER,
  });
  const before = { ...db.state.packaging.get("BOX-RB") };
  db.state.failAfterMasterWrite = true;
  await assert.rejects(
    () =>
      service.updateUnverifiedPackaging({
        packagingId: "BOX-RB",
        expectedRowVersion: before.row_version,
        patch: { name: "should not stick" },
        actor: MEASURER,
      }),
    /simulated post-master failure|PACKAGING_WRITE_FAILED/
  );
  assert.equal(db.state.packaging.get("BOX-RB").name, "Rollback");
  assert.equal(db.state.packaging.get("BOX-RB").row_version, before.row_version);
});

test("audit write failure fails closed and rolls back", async () => {
  const db = createFakeDb();
  const service = db.createService();
  db.state.failAudit = true;
  await assert.rejects(
    () =>
      service.createDraft({
        packaging: { id: "BOX-AUD", name: "Audit fail" },
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_AUDIT_WRITE_FAILED"
  );
  assert.equal(db.state.packaging.has("BOX-AUD"), false);
  assert.equal(db.state.audit.length, 0);
  assert.equal(db.state.history.length, 0);
});

test("concurrent update conflicts when row_version diverges", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-C", name: "Concurrent" },
    actor: MEASURER,
  });
  const v1 = db.state.packaging.get("BOX-C").row_version;
  await service.updateUnverifiedPackaging({
    packagingId: "BOX-C",
    expectedRowVersion: v1,
    patch: { notes: "writer-1" },
    actor: MEASURER,
  });
  await assert.rejects(
    () =>
      service.updateUnverifiedPackaging({
        packagingId: "BOX-C",
        expectedRowVersion: v1,
        patch: { notes: "writer-2" },
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_ROW_VERSION_CONFLICT"
  );
});

test("no customer-controlled packaging writes", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await assert.rejects(
    () =>
      service.createDraft({
        packaging: { id: "HACK", name: "Nope" },
        actor: { id: 9, role: "customer", customerId: 9 },
      }),
    (error) => error.code === "PACKAGING_CUSTOMER_WRITE_DENIED"
  );
  assert.throws(
    () => assertCanVerifyPackaging({ role: "customer", permissions: ["packaging_verify"] }),
    (error) => error.code === "PACKAGING_CUSTOMER_WRITE_DENIED"
  );
});

test("unverified inactive incomplete packaging cannot authorize checkout assignment", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-X", name: "Not ready", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  // Draft remains inactive even with complete dims.
  const packaging = {
    id: "BOX-X",
    ...COMPLETE_DIMS,
    status: "inactive",
    measurementStatus: "unverified",
    measurementVersion: 1,
  };
  assert.equal(packagingAllowsCheckoutQuote(packaging).ok, false);

  const assignment = await resolveServerPackagingAssignment({
    items: [{ productId: 9101, itemType: "Product" }],
    repository: {
      async getDefaultEligibility() {
        return {
          productId: 9101,
          variantId: null,
          packagingId: "BOX-X",
          isDefault: true,
          status: "active",
        };
      },
      async getPackagingById() {
        return packaging;
      },
    },
    customerPackagingId: "BOX-X",
  });
  assert.equal(assignment.ok, false);
  assert.match(assignment.reason, /inactive|unverified|packaging_/);
});

test("write service requires injectable query and transaction", () => {
  assert.throws(() => createPackagingMasterWriteService({}), /injectable query/);
  assert.throws(
    () => createPackagingMasterWriteService({ query: async () => [] }),
    /withTransaction/
  );
});

async function seedVerifiedInactive(db, service, packagingId = "BOX-ACT") {
  const id = String(packagingId).toUpperCase();
  await service.createDraft({
    packaging: { id, name: "Activation target", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  let row = db.state.packaging.get(id);
  await service.submitMeasurements({
    packagingId: id,
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MEASURER,
  });
  row = db.state.packaging.get(id);
  await service.verifyMeasurements({
    packagingId: id,
    expectedRowVersion: row.row_version,
    expectedMeasurementVersion: row.measurement_version,
    actor: VERIFIER,
  });
  return db.state.packaging.get(id);
}

function activateAuditCount(db, packagingId = "BOX-ACT") {
  const id = String(packagingId).toUpperCase();
  return db.state.audit.filter(
    (row) => row.packaging_id === id && row.action_name === "packaging.activate"
  ).length;
}

test("assessPackagingActivationReadiness enforces verified measurements", () => {
  const base = {
    ...COMPLETE_DIMS,
    status: "inactive",
    measurementStatus: "verified",
    measurementVersion: 2,
    verifiedBy: 202,
    verifiedAt: "now",
  };
  assert.equal(assessPackagingActivationReadiness(base).ok, true);
  assert.equal(assessPackagingActivationReadiness({ ...base, measurementStatus: "unverified" }).code, "PACKAGING_NOT_VERIFIED");
  assert.equal(
    assessPackagingActivationReadiness({ ...base, innerLength: null }).code,
    "PACKAGING_MEASUREMENT_INCOMPLETE"
  );
  assert.equal(
    assessPackagingActivationReadiness({ ...base, innerLength: 50, outerLength: 10 }).code,
    "PACKAGING_MEASUREMENT_INVALID"
  );
  assert.equal(
    assessPackagingActivationReadiness({ ...base, verifiedBy: null, verifiedAt: null }).code,
    "PACKAGING_VERIFICATION_STALE"
  );
  assert.equal(
    assessPackagingActivationReadiness(base, { expectedMeasurementVersion: 1 }).code,
    "PACKAGING_VERSION_CONFLICT"
  );
});

test("activate rejects unverified packaging without mutating row history or audit", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-UV-ACT", name: "Unverified", ...COMPLETE_DIMS },
    actor: MEASURER,
  });
  let row = db.state.packaging.get("BOX-UV-ACT");
  await service.submitMeasurements({
    packagingId: "BOX-UV-ACT",
    expectedRowVersion: row.row_version,
    measurements: COMPLETE_DIMS,
    actor: MEASURER,
  });
  row = db.state.packaging.get("BOX-UV-ACT");
  const snapshot = {
    row_version: row.row_version,
    history: db.state.history.length,
    audit: db.state.audit.length,
    status: row.status,
  };
  await assert.rejects(
    () =>
      service.setPackagingStatus({
        packagingId: "BOX-UV-ACT",
        status: "active",
        expectedRowVersion: row.row_version,
        expectedMeasurementVersion: row.measurement_version,
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_NOT_VERIFIED"
  );
  const after = db.state.packaging.get("BOX-UV-ACT");
  assert.equal(after.row_version, snapshot.row_version);
  assert.equal(after.status, snapshot.status);
  assert.equal(db.state.history.length, snapshot.history);
  assert.equal(db.state.audit.length, snapshot.audit);
  assert.equal(activateAuditCount(db, "BOX-UV-ACT"), 0);
});

test("activate rejects stale measurement version and missing verification metadata", async () => {
  const db = createFakeDb();
  const service = db.createService();
  const row = await seedVerifiedInactive(db, service, "BOX-STALE-ACT");
  await assert.rejects(
    () =>
      service.setPackagingStatus({
        packagingId: "BOX-STALE-ACT",
        status: "active",
        expectedRowVersion: row.row_version,
        expectedMeasurementVersion: row.measurement_version - 1,
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_VERSION_CONFLICT"
  );

  const staleMeta = db.state.packaging.get("BOX-STALE-ACT");
  staleMeta.verified_by = null;
  staleMeta.verified_at = null;
  await assert.rejects(
    () =>
      service.setPackagingStatus({
        packagingId: "BOX-STALE-ACT",
        status: "active",
        expectedRowVersion: staleMeta.row_version,
        expectedMeasurementVersion: staleMeta.measurement_version,
        actor: MEASURER,
      }),
    (error) => error.code === "PACKAGING_VERIFICATION_STALE"
  );
});

test("verified inactive packaging activates once and repeated activate is idempotent", async () => {
  const db = createFakeDb();
  const service = db.createService();
  const row = await seedVerifiedInactive(db, service, "BOX-IDEM");
  const activated = await service.setPackagingStatus({
    packagingId: "BOX-IDEM",
    status: "active",
    expectedRowVersion: row.row_version,
    expectedMeasurementVersion: row.measurement_version,
    actor: MEASURER,
  });
  assert.equal(activated.packaging.status, "active");
  assert.equal(activateAuditCount(db, "BOX-IDEM"), 1);
  assert.equal(packagingAllowsCheckoutQuote(activated.packaging).ok, true);

  const auditBeforeRepeat = db.state.audit.length;
  const repeat = await service.setPackagingStatus({
    packagingId: "BOX-IDEM",
    status: "active",
    expectedRowVersion: activated.packaging.rowVersion,
    expectedMeasurementVersion: activated.packaging.measurementVersion,
    actor: MEASURER,
  });
  assert.equal(repeat.idempotent, true);
  assert.equal(db.state.audit.length, auditBeforeRepeat);
  assert.equal(activateAuditCount(db, "BOX-IDEM"), 1);
});

test("concurrent activate requests serialize to one audit event", async () => {
  const db = createFakeDb();
  const service = db.createService();
  const row = await seedVerifiedInactive(db, service, "BOX-CONC");
  const payload = {
    packagingId: "BOX-CONC",
    status: "active",
    expectedRowVersion: row.row_version,
    expectedMeasurementVersion: row.measurement_version,
    actor: MEASURER,
  };
  const [first, second] = await Promise.all([
    service.setPackagingStatus({ ...payload }),
    service.setPackagingStatus({ ...payload }),
  ]);
  const results = [first, second];
  assert.ok(results.some((result) => result.ok && result.packaging.status === "active"));
  assert.ok(results.some((result) => result.idempotent === true || result.ok));
  assert.equal(activateAuditCount(db, "BOX-CONC"), 1);
  assert.equal(db.state.packaging.get("BOX-CONC").status, "active");
});

test("deactivate still works after guarded activation", async () => {
  const db = createFakeDb();
  const service = db.createService();
  const row = await seedVerifiedInactive(db, service, "BOX-DEACT");
  const activated = await service.setPackagingStatus({
    packagingId: "BOX-DEACT",
    status: "active",
    expectedRowVersion: row.row_version,
    expectedMeasurementVersion: row.measurement_version,
    actor: MEASURER,
  });
  const deactivated = await service.setPackagingStatus({
    packagingId: "BOX-DEACT",
    status: "inactive",
    expectedRowVersion: activated.packaging.rowVersion,
    actor: MEASURER,
  });
  assert.equal(deactivated.packaging.status, "inactive");
  assert.ok(
    db.state.audit.some(
      (entry) => entry.packaging_id === "BOX-DEACT" && entry.action_name === "packaging.deactivate"
    )
  );
});

function deactivateAuditCount(db, packagingId) {
  const id = String(packagingId).toUpperCase();
  return db.state.audit.filter(
    (row) => row.packaging_id === id && row.action_name === "packaging.deactivate"
  ).length;
}

test("already inactive packaging deactivates as an idempotent no-op", async () => {
  const db = createFakeDb();
  const service = db.createService();
  await service.createDraft({
    packaging: { id: "BOX-INACT", name: "Already inactive" },
    actor: MEASURER,
  });
  const row = db.state.packaging.get("BOX-INACT");
  const auditBefore = db.state.audit.length;
  const historyBefore = db.state.history.length;
  const repeat = await service.setPackagingStatus({
    packagingId: "BOX-INACT",
    status: "inactive",
    expectedRowVersion: row.row_version - 1,
    actor: MEASURER,
  });
  assert.equal(repeat.idempotent, true);
  assert.equal(repeat.packaging.status, "inactive");
  assert.equal(db.state.packaging.get("BOX-INACT").row_version, row.row_version);
  assert.equal(db.state.audit.length, auditBefore);
  assert.equal(db.state.history.length, historyBefore);
  assert.equal(deactivateAuditCount(db, "BOX-INACT"), 0);
});

test("repeated and concurrent deactivation produce one audit entry", async () => {
  const db = createFakeDb();
  const service = db.createService();
  const row = await seedVerifiedInactive(db, service, "BOX-DEACT-IDEM");
  const activated = await service.setPackagingStatus({
    packagingId: "BOX-DEACT-IDEM",
    status: "active",
    expectedRowVersion: row.row_version,
    expectedMeasurementVersion: row.measurement_version,
    actor: MEASURER,
  });
  const payload = {
    packagingId: "BOX-DEACT-IDEM",
    status: "inactive",
    expectedRowVersion: activated.packaging.rowVersion,
    actor: MEASURER,
  };
  await assert.rejects(
    () => service.setPackagingStatus({ ...payload, expectedRowVersion: 1 }),
    (error) => error.code === "PACKAGING_ROW_VERSION_CONFLICT"
  );
  assert.equal(db.state.packaging.get("BOX-DEACT-IDEM").status, "active");
  const [first, second] = await Promise.all([
    service.setPackagingStatus({ ...payload }),
    service.setPackagingStatus({ ...payload }),
  ]);
  assert.equal(first.packaging.status, "inactive");
  assert.equal(second.idempotent, true);
  assert.equal(deactivateAuditCount(db, "BOX-DEACT-IDEM"), 1);
  const versionAfter = db.state.packaging.get("BOX-DEACT-IDEM").row_version;
  const auditAfter = db.state.audit.length;
  const again = await service.setPackagingStatus({
    ...payload,
    expectedRowVersion: versionAfter,
  });
  assert.equal(again.idempotent, true);
  assert.equal(db.state.packaging.get("BOX-DEACT-IDEM").row_version, versionAfter);
  assert.equal(db.state.audit.length, auditAfter);
  assert.equal(deactivateAuditCount(db, "BOX-DEACT-IDEM"), 1);
});
