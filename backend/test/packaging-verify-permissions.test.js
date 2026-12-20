/**
 * Step 352B-1 — source-only packaging verification permission hardening tests.
 * No database connections.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  assertCanVerifyPackaging,
  assertNotSelfVerification,
  assertPackagingVerificationTransitionAllowed,
  canManagePackaging,
  canVerifyPackaging,
} from "../services/packaging-master-permissions.js";
import {
  packagingActorFromRequest,
  requirePackagingVerifyAccess,
  revokePackagingVerification,
  savePackagingMaster,
  setPackagingMasterStoreForTests,
  verifyPackagingMeasurements,
} from "../controllers/packaging-master.controller.js";
import { createMemoryPackagingStore } from "../services/packaging-master-store.js";
import {
  resetPackagingMysqlAdminServicesForTests,
  resolvePackagingMysqlAdminServices,
  setPackagingMysqlAdminServicesForTests,
} from "../services/packaging-master-mysql-admin.js";
import { createPackagingMasterWriteService } from "../services/packaging-master-write.js";

const DIMS = {
  innerLength: 18,
  innerWidth: 12,
  innerHeight: 8,
  outerLength: 20,
  outerWidth: 15,
  outerHeight: 10,
  emptyWeight: 20,
  dimensionUnit: "cm",
  weightUnit: "g",
};

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createWriteHarness() {
  const packaging = new Map();
  const history = [];
  const audit = [];

  const query = async (sql, params = []) => {
    const text = String(sql);
    if (/FROM packaging_master/i.test(text) && /WHERE id =/i.test(text)) {
      const row = packaging.get(String(params[0] || "").toUpperCase());
      return row ? [{ ...row }] : [];
    }
    if (/INSERT INTO packaging_master/i.test(text)) {
      const id = String(params[0]).toUpperCase();
      packaging.set(id, {
        id,
        name: params[1],
        inner_length: params[2],
        inner_width: params[3],
        inner_height: params[4],
        outer_length: params[5],
        outer_width: params[6],
        outer_height: params[7],
        empty_weight: params[8],
        dimension_unit: params[9],
        weight_unit: params[10],
        status: "inactive",
        measurement_status: params[11],
        measurement_version: 1,
        row_version: 1,
        notes: params[12],
        created_by: params[13],
        updated_by: params[14],
        verified_by: null,
        verified_at: null,
      });
      return { affectedRows: 1 };
    }
    if (/UPDATE packaging_master/i.test(text)) {
      let id;
      let expected;
      if (/AND measurement_version = \?/i.test(text)) {
        id = String(params[params.length - 3]).toUpperCase();
        expected = Number(params[params.length - 2]);
      } else {
        id = String(params[params.length - 2]).toUpperCase();
        expected = Number(params[params.length - 1]);
      }
      const row = packaging.get(id);
      if (!row || Number(row.row_version) !== expected) return { affectedRows: 0 };
      if (/measurement_status = 'verified'/i.test(text)) {
        row.measurement_status = "verified";
        row.verified_by = params[0];
        row.updated_by = params[1];
      } else if (/measurement_status = 'unverified'/i.test(text) && params.length <= 4) {
        row.measurement_status = "unverified";
        row.measurement_version = params[0];
        row.verified_by = null;
        row.verified_at = null;
        row.updated_by = params[1];
      } else if (/SET inner_length = \?/i.test(text)) {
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
      }
      row.row_version = Number(row.row_version) + 1;
      return { affectedRows: 1 };
    }
    if (/INSERT INTO packaging_measurement_history/i.test(text)) {
      history.push({ packaging_id: params[0], action: params[3] });
      return { affectedRows: 1 };
    }
    if (/INSERT INTO packaging_audit_log/i.test(text)) {
      audit.push({ action_name: params[4] });
      return { affectedRows: 1 };
    }
    if (/FROM packaging_measurement_history|FROM packaging_audit_log/i.test(text)) return [];
    throw new Error(`unhandled: ${text.slice(0, 60)}`);
  };

  const withTransaction = async (work) => work({ query });
  const write = createPackagingMasterWriteService({
    query,
    withTransaction,
    env: {},
    policy: { allowSelfVerify: false },
  });
  return { write, packaging, history, audit };
}

test("Super Admin without packaging_verify is denied", () => {
  const admin = { id: 1, role: "Super Admin", permissions: [] };
  assert.equal(canVerifyPackaging(admin), false);
  assert.throws(() => assertCanVerifyPackaging(admin), (e) => e.code === "PACKAGING_VERIFY_DENIED");
});

test("Technical Developer without packaging_verify is denied", () => {
  const admin = { id: 2, role: "Technical Developer", permissions: ["shipping"] };
  assert.equal(canVerifyPackaging(admin), false);
  assert.throws(() => assertCanVerifyPackaging(admin), (e) => e.code === "PACKAGING_VERIFY_DENIED");
});

test("shipping-only staff is denied verification", () => {
  const admin = { id: 3, role: "Staff", permissions: ["shipping"] };
  assert.equal(canManagePackaging(admin), true);
  assert.equal(canVerifyPackaging(admin), false);
  assert.throws(() => assertCanVerifyPackaging(admin), (e) => e.code === "PACKAGING_VERIFY_DENIED");
});

test("authorized verifier is permitted", () => {
  const admin = { id: 4, role: "Staff", permissions: ["packaging_verify"] };
  assert.equal(canVerifyPackaging(admin), true);
  assert.equal(assertCanVerifyPackaging(admin), true);
});

test("authorized verifier approving own measurements is denied", () => {
  const admin = { id: 55, role: "Staff", permissions: ["shipping", "packaging_verify"] };
  assert.throws(
    () =>
      assertNotSelfVerification({
        admin,
        updatedByAdminId: 55,
        measuredByAdminId: 55,
        policy: { allowSelfVerify: false },
      }),
    (e) => e.code === "PACKAGING_SELF_VERIFY_DENIED"
  );
});

test("forged request-body roles cannot elevate verify rights", () => {
  const actor = packagingActorFromRequest({
    admin: { id: 7, role: "Staff", permissions: ["shipping"] },
    body: { role: "Super Admin", permissions: ["packaging_verify"], id: 1 },
  });
  assert.equal(actor.id, 7);
  assert.deepEqual(actor.permissions, ["shipping"]);
  assert.equal(canVerifyPackaging(actor), false);
});

test("customer actor is denied", () => {
  assert.throws(
    () => assertCanVerifyPackaging({ id: 9, role: "customer", permissions: ["packaging_verify"] }),
    (e) => e.code === "PACKAGING_CUSTOMER_WRITE_DENIED"
  );
});

test("missing permissions and missing actor id fail closed", () => {
  assert.equal(canVerifyPackaging({ role: "Super Admin" }), false);
  assert.equal(canVerifyPackaging({}), false);
  assert.throws(
    () => assertCanVerifyPackaging({ role: "Staff", permissions: ["packaging_verify"] }),
    (e) => e.code === "PACKAGING_VERIFIER_ID_REQUIRED"
  );
  assert.throws(
    () => assertCanVerifyPackaging({ id: 1, permissions: null }),
    (e) => e.code === "PACKAGING_VERIFY_DENIED"
  );
});

test("verification revocation requires packaging_verify (write service)", async () => {
  const { write, packaging } = createWriteHarness();
  const measurer = { id: 10, role: "Staff", permissions: ["shipping"] };
  const verifier = { id: 20, role: "Staff", permissions: ["packaging_verify"] };
  const privilegedNoVerify = { id: 30, role: "Super Admin", permissions: [] };

  await write.createDraft({ packaging: { id: "BOX-R", name: "Revoke", ...DIMS }, actor: measurer });
  let row = packaging.get("BOX-R");
  await write.submitMeasurements({
    packagingId: "BOX-R",
    expectedRowVersion: row.row_version,
    measurements: DIMS,
    actor: measurer,
  });
  row = packaging.get("BOX-R");
  await write.verifyMeasurements({
    packagingId: "BOX-R",
    expectedRowVersion: row.row_version,
    actor: verifier,
  });
  row = packaging.get("BOX-R");

  await assert.rejects(
    () =>
      write.revokeVerification({
        packagingId: "BOX-R",
        expectedRowVersion: row.row_version,
        actor: privilegedNoVerify,
      }),
    (e) => e.code === "PACKAGING_VERIFY_DENIED"
  );
  await assert.rejects(
    () =>
      write.revokeVerification({
        packagingId: "BOX-R",
        expectedRowVersion: row.row_version,
        actor: measurer,
      }),
    (e) => e.code === "PACKAGING_VERIFY_DENIED"
  );

  const revoked = await write.revokeVerification({
    packagingId: "BOX-R",
    expectedRowVersion: row.row_version,
    actor: verifier,
  });
  assert.equal(revoked.packaging.measurementStatus, "unverified");
});

test("HTTP verify middleware denies Super Admin without packaging_verify", () => {
  const req = {
    admin: { id: 1, role: "Super Admin", permissions: [] },
    body: { role: "Super Admin", permissions: ["packaging_verify"] },
  };
  const res = mockRes();
  let next = false;
  requirePackagingVerifyAccess(req, res, () => {
    next = true;
  });
  assert.equal(next, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "PACKAGING_VERIFY_DENIED");
});

test("HTTP verify/unverify handlers deny privileged roles without packaging_verify", async () => {
  const { write, packaging } = createWriteHarness();
  setPackagingMysqlAdminServicesForTests({ write, reads: write.reads, backend: "mysql" });
  const measurer = { id: 10, role: "Staff", permissions: ["shipping"] };
  const env = { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" };

  await write.createDraft({ packaging: { id: "BOX-H", name: "Http", ...DIMS }, actor: measurer });
  let row = packaging.get("BOX-H");
  await write.submitMeasurements({
    packagingId: "BOX-H",
    expectedRowVersion: row.row_version,
    measurements: DIMS,
    actor: measurer,
  });
  row = packaging.get("BOX-H");

  const denyRes = mockRes();
  await verifyPackagingMeasurements(
    {
      admin: { id: 1, role: "Technical Developer", permissions: [] },
      params: { id: "BOX-H" },
      body: { expectedRowVersion: row.row_version },
      packagingEnv: env,
    },
    denyRes
  );
  assert.equal(denyRes.statusCode, 403);
  assert.equal(denyRes.body.code, "PACKAGING_VERIFY_DENIED");

  const okRes = mockRes();
  await verifyPackagingMeasurements(
    {
      admin: { id: 20, role: "Staff", permissions: ["packaging_verify"] },
      params: { id: "BOX-H" },
      body: { expectedRowVersion: row.row_version },
      packagingEnv: env,
    },
    okRes
  );
  assert.equal(okRes.body.packaging.measurementStatus, "verified");

  row = packaging.get("BOX-H");
  const unverifyDeny = mockRes();
  await revokePackagingVerification(
    {
      admin: { id: 1, role: "Super Admin", permissions: ["shipping"] },
      params: { id: "BOX-H" },
      body: { expectedRowVersion: row.row_version },
      packagingEnv: env,
    },
    unverifyDeny
  );
  assert.equal(unverifyDeny.statusCode, 403);
  assert.equal(unverifyDeny.body.code, "PACKAGING_VERIFY_DENIED");

  resetPackagingMysqlAdminServicesForTests();
});

test("JSON admin save cannot set verified without packaging_verify", async () => {
  setPackagingMasterStoreForTests(createMemoryPackagingStore([]));
  const res = mockRes();
  await savePackagingMaster(
    {
      admin: { id: 1, role: "Super Admin", permissions: [] },
      body: {
        id: "BOX-JSON-V",
        name: "JSON verified attempt",
        ...DIMS,
        status: "active",
        measurementStatus: "verified",
      },
      packagingEnv: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "false" },
    },
    res
  );
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "PACKAGING_VERIFY_DENIED");
});

test("JSON verification transition helper matches verify/unverify rules", () => {
  assert.throws(
    () =>
      assertPackagingVerificationTransitionAllowed({
        admin: { id: 1, role: "Super Admin", permissions: [] },
        previousMeasurementStatus: "unverified",
        nextMeasurementStatus: "verified",
      }),
    (e) => e.code === "PACKAGING_VERIFY_DENIED"
  );
  assert.equal(
    assertPackagingVerificationTransitionAllowed({
      admin: { id: 2, permissions: ["packaging_verify"] },
      previousMeasurementStatus: "unverified",
      nextMeasurementStatus: "verified",
    }),
    true
  );
});

test("isolated harness must not enable commerce-pool wiring", async () => {
  resetPackagingMysqlAdminServicesForTests();
  await assert.rejects(
    () =>
      resolvePackagingMysqlAdminServices({
        PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1",
        PACKAGING_MASTER_MYSQL_ADMIN_WIRE_COMMERCE: "0",
      }),
    (e) => e.code === "PACKAGING_MYSQL_ADMIN_UNAVAILABLE"
  );
  // Injected services are the only allowed path for isolated 3315 tests.
  setPackagingMysqlAdminServicesForTests({ write: {}, reads: {}, backend: "mysql-injected" });
  const resolved = await resolvePackagingMysqlAdminServices({
    PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1",
    PACKAGING_MASTER_MYSQL_ADMIN_WIRE_COMMERCE: "0",
  });
  assert.equal(resolved.backend, "mysql-injected");
  resetPackagingMysqlAdminServicesForTests();
});
