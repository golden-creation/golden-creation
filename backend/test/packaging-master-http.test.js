/**
 * Step 352A — source-only Packaging Master admin HTTP flag/gating tests.
 * No real MySQL/MariaDB connections.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  activatePackagingMaster,
  deactivatePackagingMaster,
  getPackagingMaster,
  listPackagingEligibility,
  listPackagingMaster,
  packagingActorFromRequest,
  packagingHttpStatus,
  removePackagingMaster,
  requirePackagingManageAccess,
  requirePackagingReadAccess,
  requirePackagingVerifyAccess,
  savePackagingMaster,
  setPackagingMasterStoreForTests,
  submitPackagingMeasurements,
  upsertPackagingEligibility,
  verifyPackagingMeasurements,
  deactivatePackagingEligibility,
} from "../controllers/packaging-master.controller.js";
import { createMemoryPackagingStore } from "../services/packaging-master-store.js";
import { packagingMasterMysqlAdminEnabled } from "../services/packaging-master-admin-flag.js";
import {
  resetPackagingMysqlAdminServicesForTests,
  setPackagingMysqlAdminServicesForTests,
} from "../services/packaging-master-mysql-admin.js";
import { createPackagingMasterWriteService } from "../services/packaging-master-write.js";
import { packagingAllowsCheckoutQuote } from "../services/packaging-master.js";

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

function mockReq({ admin, body, params, query, env } = {}) {
  return {
    admin,
    body: body || {},
    params: params || {},
    query: query || {},
    packagingEnv: env || { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "false" },
  };
}

const MEASURER = {
  id: 11,
  name: "Measurer",
  role: "Staff",
  permissions: ["shipping"],
};
const VERIFIER = {
  id: 22,
  name: "Verifier",
  role: "Staff",
  permissions: ["packaging_verify"],
};
const BOTH = {
  id: 11,
  name: "BothSameAsMeasurer",
  role: "Staff",
  permissions: ["shipping", "packaging_verify"],
};

function createInjectedMysql({ failAudit = false, failWrite = false } = {}) {
  const packaging = new Map();
  const history = [];
  const audit = [];
  const eligibility = [];
  let rowSeq = 1;
  let eligibilitySeq = 1;

  const query = async (sql, params = []) => {
    const text = String(sql);
    if (/FROM packaging_master/i.test(text) && /WHERE id =/i.test(text)) {
      const id = String(params[0] || "").toUpperCase();
      const row = packaging.get(id);
      return row ? [{ ...row }] : [];
    }
    if (/FROM packaging_master/i.test(text) && /ORDER BY id/i.test(text)) {
      return [...packaging.values()].map((row) => ({ ...row }));
    }
    if (/INSERT INTO packaging_master/i.test(text)) {
      if (failWrite) throw new Error("forced write failure");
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
      let expectedRowVersion;
      if (/AND measurement_version = \?/i.test(text)) {
        id = String(params[params.length - 3]).toUpperCase();
        expectedRowVersion = Number(params[params.length - 2]);
      } else {
        id = String(params[params.length - 2]).toUpperCase();
        expectedRowVersion = Number(params[params.length - 1]);
      }
      const row = packaging.get(id);
      if (!row || Number(row.row_version) !== expectedRowVersion) return { affectedRows: 0 };
      if (/measurement_status = 'verified'/i.test(text)) {
        row.measurement_status = "verified";
        row.verified_by = params[0];
        row.verified_at = new Date().toISOString();
        row.updated_by = params[1];
      } else if (/measurement_status = 'unverified'/i.test(text) && /SET inner_length/i.test(text)) {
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
      } else if (/SET status = \?/i.test(text)) {
        row.status = params[0];
        row.updated_by = params[1];
      } else if (/SET name = \?/i.test(text)) {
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
        });
      }
      row.row_version = Number(row.row_version) + 1;
      return { affectedRows: 1 };
    }
    if (/INSERT INTO packaging_measurement_history/i.test(text)) {
      history.push({ id: rowSeq++, packaging_id: params[0], measurement_version: params[1], action: params[3] });
      return { affectedRows: 1 };
    }
    if (/INSERT INTO packaging_audit_log/i.test(text)) {
      if (failAudit) {
        throw Object.assign(new Error("forced audit failure"), { code: "ER_AUDIT" });
      }
      audit.push({ id: rowSeq++, action_name: params[4], packaging_id: params[7] });
      return { affectedRows: 1 };
    }
    if (/FROM packaging_measurement_history/i.test(text)) {
      return history.filter((row) => row.packaging_id === String(params[0]).toUpperCase());
    }
    if (/FROM packaging_audit_log/i.test(text)) {
      return audit.filter((row) => row.packaging_id === String(params[0]).toUpperCase());
    }
    if (/FROM products/i.test(text)) return params[0] === 9101 || params[0] === 1 ? [{ id: params[0] }] : [];
    if (/FROM product_variants/i.test(text)) {
      if (params[0] === 9201) return [{ id: 9201, product_id: 9101 }];
      return params[0] === 2 ? [{ id: 2, product_id: 99 }] : [];
    }
    if (/FROM packaging_sku_eligibility/i.test(text) && /WHERE packaging_id = \?/i.test(text) && !/variant_key/i.test(text)) {
      const pkg = String(params[0] || "").toUpperCase();
      return eligibility.filter((row) => String(row.packaging_id).toUpperCase() === pkg).map((row) => ({ ...row }));
    }
    if (/FROM packaging_sku_eligibility/i.test(text) && /WHERE id = \?/i.test(text)) {
      const row = eligibility.find((item) => Number(item.id) === Number(params[0]));
      return row ? [{ ...row }] : [];
    }
    if (/FROM packaging_sku_eligibility/i.test(text) && /variant_key/i.test(text)) {
      const pid = Number(params[0]);
      const pkg = String(params[1] || "").toUpperCase();
      const vkey = Number(params[2]);
      const row = eligibility.find(
        (item) =>
          Number(item.product_id) === pid &&
          String(item.packaging_id).toUpperCase() === pkg &&
          Number(item.variant_id == null ? 0 : item.variant_id) === vkey
      );
      return row ? [{ ...row }] : [];
    }
    if (/FROM packaging_sku_eligibility/i.test(text)) return [];
    if (/INSERT INTO packaging_sku_eligibility/i.test(text)) {
      const id = eligibilitySeq++;
      eligibility.push({
        id,
        product_id: params[0],
        variant_id: params[1],
        packaging_id: String(params[2]).toUpperCase(),
        is_default: params[3],
        status: params[4],
        approved_by: params[5],
        approved_at: new Date().toISOString(),
        notes: params[7] || "",
      });
      return { affectedRows: 1, insertId: id };
    }
    if (/UPDATE packaging_sku_eligibility/i.test(text) && /SET status = 'inactive'/i.test(text)) {
      const row = eligibility.find((item) => Number(item.id) === Number(params[params.length - 1]));
      if (row) {
        row.status = "inactive";
        row.updated_by = params[0];
      }
      return { affectedRows: row ? 1 : 0 };
    }
    if (/UPDATE packaging_sku_eligibility/i.test(text)) {
      const id = Number(params[params.length - 1]);
      const row = eligibility.find((item) => Number(item.id) === id);
      if (row) {
        row.is_default = params[0];
        row.status = params[1];
        row.notes = params[2];
        row.approved_by = params[3];
      }
      return { affectedRows: row ? 1 : 0 };
    }
    throw new Error(`unhandled sql: ${text.slice(0, 80)}`);
  };

  const withTransaction = async (work) => {
    const snap = {
      packaging: new Map([...packaging.entries()].map(([k, v]) => [k, { ...v }])),
      history: [...history],
      audit: [...audit],
      eligibility: eligibility.map((row) => ({ ...row })),
    };
    try {
      return await work({ query });
    } catch (error) {
      packaging.clear();
      for (const [k, v] of snap.packaging) packaging.set(k, v);
      history.splice(0, history.length, ...snap.history);
      audit.splice(0, audit.length, ...snap.audit);
      eligibility.splice(0, eligibility.length, ...snap.eligibility);
      throw error;
    }
  };

  const write = createPackagingMasterWriteService({
    query,
    withTransaction,
    env: {},
    policy: { allowSelfVerify: false },
  });
  return {
    write,
    reads: write.reads,
    backend: "mysql",
    state: { packaging, history, audit, eligibility },
  };
}

test("feature flag defaults OFF", () => {
  assert.equal(packagingMasterMysqlAdminEnabled({}), false);
  assert.equal(packagingMasterMysqlAdminEnabled({ PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "false" }), false);
  assert.equal(packagingMasterMysqlAdminEnabled({ PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" }), true);
});

test("flag OFF keeps JSON store behavior", async () => {
  resetPackagingMysqlAdminServicesForTests();
  setPackagingMasterStoreForTests(
    createMemoryPackagingStore([
      {
        id: "BOX-JSON",
        name: "JSON box",
        outerLength: 20,
        outerWidth: 15,
        outerHeight: 10,
        emptyWeight: 20,
        innerLength: 18,
        innerWidth: 12,
        innerHeight: 8,
        status: "active",
        measurementStatus: "verified",
        measurementVersion: 1,
      },
    ])
  );
  const res = mockRes();
  await listPackagingMaster(
    mockReq({ admin: MEASURER, env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "false" } }),
    res
  );
  assert.equal(res.body.backend, "json");
  assert.equal(res.body.items[0].id, "BOX-JSON");
});

test("flag ON selects MySQL handlers without JSON fallback", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  const res = mockRes();
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-HTTP", name: "HTTP draft" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.backend, "mysql");
  assert.equal(res.body.packaging.id, "BOX-HTTP");
  assert.equal(res.body.checkoutEligible, false);
});

test("flag ON with missing DB fails closed — no JSON fallback", async () => {
  resetPackagingMysqlAdminServicesForTests();
  const res = mockRes();
  await listPackagingMaster(
    mockReq({
      admin: MEASURER,
      env: {
        PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1",
        // Commerce wire left OFF — must fail closed without opening a DB pool.
        PACKAGING_MASTER_MYSQL_ADMIN_WIRE_COMMERCE: "0",
      },
    }),
    res
  );
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "PACKAGING_MYSQL_ADMIN_UNAVAILABLE");
  assert.notEqual(res.body.backend, "json");
});

test("actor is taken from session — forged body roles ignored", () => {
  const actor = packagingActorFromRequest({
    admin: MEASURER,
    body: { role: "Super Admin", permissions: ["packaging_verify"], id: 999 },
  });
  assert.equal(actor.id, 11);
  assert.equal(actor.role, "Staff");
  assert.deepEqual(actor.permissions, ["shipping"]);
});

test("unauthorized verification rejected", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-V", name: "V" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  const row = injected.state.packaging.get("BOX-V");
  await submitPackagingMeasurements(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-V" },
      body: {
        expectedRowVersion: row.row_version,
        measurements: {
          innerLength: 18,
          innerWidth: 12,
          innerHeight: 8,
          outerLength: 20,
          outerWidth: 15,
          outerHeight: 10,
          emptyWeight: 20,
        },
      },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  const measured = injected.state.packaging.get("BOX-V");
  const res = mockRes();
  await verifyPackagingMeasurements(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-V" },
      body: { expectedRowVersion: measured.row_version },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "PACKAGING_VERIFY_DENIED");
});

test("self-approval denial at verify", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  await savePackagingMaster(
    mockReq({
      admin: BOTH,
      body: { id: "BOX-SELF", name: "Self" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  let row = injected.state.packaging.get("BOX-SELF");
  await submitPackagingMeasurements(
    mockReq({
      admin: BOTH,
      params: { id: "BOX-SELF" },
      body: {
        expectedRowVersion: row.row_version,
        measurements: {
          innerLength: 18,
          innerWidth: 12,
          innerHeight: 8,
          outerLength: 20,
          outerWidth: 15,
          outerHeight: 10,
          emptyWeight: 20,
        },
      },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  row = injected.state.packaging.get("BOX-SELF");
  const res = mockRes();
  await verifyPackagingMeasurements(
    mockReq({
      admin: BOTH,
      params: { id: "BOX-SELF" },
      body: { expectedRowVersion: row.row_version },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "PACKAGING_SELF_VERIFY_DENIED");
});

test("stale row version rejected", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-STALE", name: "Stale" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  const res = mockRes();
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-STALE" },
      body: { id: "BOX-STALE", name: "Nope", expectedRowVersion: 99 },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "PACKAGING_ROW_VERSION_CONFLICT");
});

test("invalid eligibility pairing fails", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-E", name: "E" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  const res = mockRes();
  await upsertPackagingEligibility(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-E" },
      body: { productId: 1, variantId: 2, packagingId: "BOX-E" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "PACKAGING_VARIANT_PRODUCT_MISMATCH");
});

test("audit failure rolls back and returns safe error", async () => {
  const injected = createInjectedMysql({ failAudit: true });
  setPackagingMysqlAdminServicesForTests(injected);
  const res = mockRes();
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-AUD", name: "Audit fail" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "PACKAGING_AUDIT_WRITE_FAILED");
  assert.equal(injected.state.packaging.has("BOX-AUD"), false);
  assert.equal(injected.state.audit.length, 0);
  assert.ok(!/forced audit|ER_AUDIT|SQL/i.test(res.body.message));
});

test("customers cannot access manage middleware", () => {
  const req = mockReq({ admin: { id: 9, role: "customer", customerId: 9 } });
  const res = mockRes();
  let nextCalled = false;
  requirePackagingManageAccess(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});

test("customers cannot access verify middleware", () => {
  const req = mockReq({
    admin: { id: 9, role: "customer", permissions: ["packaging_verify"] },
  });
  const res = mockRes();
  let nextCalled = false;
  requirePackagingVerifyAccess(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});

test("MySQL path rejects hard delete", async () => {
  setPackagingMysqlAdminServicesForTests(createInjectedMysql());
  const res = mockRes();
  await removePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-X" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.statusCode, 405);
  assert.equal(res.body.code, "PACKAGING_DELETE_UNSUPPORTED");
});

test("inactive packaging cannot authorize checkout", () => {
  assert.equal(
    packagingAllowsCheckoutQuote({
      id: "BOX",
      status: "inactive",
      measurementStatus: "verified",
      outerLength: 20,
      outerWidth: 15,
      outerHeight: 10,
      emptyWeight: 20,
      innerLength: 18,
      innerWidth: 12,
      innerHeight: 8,
    }).ok,
    false
  );
});

test("safe HTTP status mapping hides SQL classes as 503", () => {
  assert.equal(packagingHttpStatus({ code: "PACKAGING_AUDIT_WRITE_FAILED" }), 503);
  assert.equal(packagingHttpStatus({ code: "PACKAGING_ROW_VERSION_CONFLICT" }), 409);
  assert.equal(packagingHttpStatus({ code: "PACKAGING_VERIFY_DENIED" }), 403);
  assert.equal(packagingHttpStatus({ code: "PACKAGING_NOT_VERIFIED" }), 400);
  assert.equal(packagingHttpStatus({ code: "PACKAGING_VERIFICATION_STALE" }), 409);
});

test("activate endpoint requires MySQL flag", async () => {
  const res = mockRes();
  await activatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "false" },
    }),
    res
  );
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "PACKAGING_MYSQL_ADMIN_DISABLED");
});

const HTTP_DIMS = {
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

async function seedHttpVerifiedInactive(injected, packagingId = "BOX-HTTP-ACT") {
  const env = { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" };
  await savePackagingMaster(
    mockReq({ admin: MEASURER, body: { id: packagingId, name: "HTTP activate", ...HTTP_DIMS }, env }),
    mockRes()
  );
  let row = injected.state.packaging.get(String(packagingId).toUpperCase());
  await submitPackagingMeasurements(
    mockReq({
      admin: MEASURER,
      params: { id: packagingId },
      body: { expectedRowVersion: row.row_version, measurements: HTTP_DIMS },
      env,
    }),
    mockRes()
  );
  row = injected.state.packaging.get(String(packagingId).toUpperCase());
  const verifyRes = mockRes();
  await verifyPackagingMeasurements(
    mockReq({
      admin: VERIFIER,
      params: { id: packagingId },
      body: {
        expectedRowVersion: row.row_version,
        expectedMeasurementVersion: row.measurement_version,
      },
      env,
    }),
    verifyRes
  );
  assert.equal(verifyRes.statusCode, 200);
  return injected.state.packaging.get(String(packagingId).toUpperCase());
}

test("activate endpoint rejects unverified packaging with 400", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  const env = { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" };
  await savePackagingMaster(
    mockReq({ admin: MEASURER, body: { id: "BOX-UNVER", name: "UV", ...HTTP_DIMS }, env }),
    mockRes()
  );
  let row = injected.state.packaging.get("BOX-UNVER");
  await submitPackagingMeasurements(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-UNVER" },
      body: { expectedRowVersion: row.row_version, measurements: HTTP_DIMS },
      env,
    }),
    mockRes()
  );
  row = injected.state.packaging.get("BOX-UNVER");
  const auditBefore = injected.state.audit.length;
  const res = mockRes();
  await activatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-UNVER" },
      body: {
        expectedRowVersion: row.row_version,
        expectedMeasurementVersion: row.measurement_version,
      },
      env,
    }),
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "PACKAGING_NOT_VERIFIED");
  assert.equal(injected.state.audit.length, auditBefore);
  assert.equal(injected.state.packaging.get("BOX-UNVER").status, "inactive");
});

test("activate endpoint succeeds for verified packaging and blocks stale measurement version", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  const env = { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" };
  const row = await seedHttpVerifiedInactive(injected, "BOX-OK-ACT");
  const staleRes = mockRes();
  await activatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-OK-ACT" },
      body: {
        expectedRowVersion: row.row_version,
        expectedMeasurementVersion: row.measurement_version - 1,
      },
      env,
    }),
    staleRes
  );
  assert.equal(staleRes.statusCode, 409);
  assert.equal(staleRes.body.code, "PACKAGING_VERSION_CONFLICT");

  const okRes = mockRes();
  await activatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-OK-ACT" },
      body: {
        expectedRowVersion: row.row_version,
        expectedMeasurementVersion: row.measurement_version,
      },
      env,
    }),
    okRes
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.packaging.status, "active");
  assert.equal(okRes.body.checkoutEligible, true);
  const activateAudits = injected.state.audit.filter((entry) => entry.action_name === "packaging.activate");
  assert.equal(activateAudits.length, 1);

  const repeatRes = mockRes();
  await activatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-OK-ACT" },
      body: {
        expectedRowVersion: okRes.body.packaging.rowVersion,
        expectedMeasurementVersion: okRes.body.packaging.measurementVersion,
      },
      env,
    }),
    repeatRes
  );
  assert.equal(repeatRes.statusCode, 200);
  assert.equal(repeatRes.body.idempotent, true);
  assert.equal(
    injected.state.audit.filter((entry) => entry.action_name === "packaging.activate").length,
    1
  );

  const deactivateRes = mockRes();
  await deactivatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-OK-ACT" },
      body: { expectedRowVersion: okRes.body.packaging.rowVersion },
      env,
    }),
    deactivateRes
  );
  assert.equal(deactivateRes.statusCode, 200);
  assert.equal(deactivateRes.body.packaging.status, "inactive");
  const versionAfter = deactivateRes.body.packaging.rowVersion;
  const deactivateAudits = injected.state.audit.filter((entry) => entry.action_name === "packaging.deactivate");
  assert.equal(deactivateAudits.length, 1);

  const deactivateRepeat = mockRes();
  await deactivatePackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-OK-ACT" },
      body: { expectedRowVersion: versionAfter },
      env,
    }),
    deactivateRepeat
  );
  assert.equal(deactivateRepeat.statusCode, 200);
  assert.equal(deactivateRepeat.body.idempotent, true);
  assert.equal(injected.state.packaging.get("BOX-OK-ACT").row_version, versionAfter);
  assert.equal(
    injected.state.audit.filter((entry) => entry.action_name === "packaging.deactivate").length,
    1
  );
});

test("get packaging under MySQL uses injected reads", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-GET", name: "Get me" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  const res = mockRes();
  await getPackagingMaster(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-GET" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    res
  );
  assert.equal(res.body.backend, "mysql");
  assert.equal(res.body.packaging.id, "BOX-GET");
  assert.equal(res.body.checkoutEligible, false);
});

test("failed transactions do not leave committed audit events (injected)", async () => {
  const injected = createInjectedMysql({ failAudit: true });
  setPackagingMysqlAdminServicesForTests(injected);
  const beforeAudit = injected.state.audit.length;
  await savePackagingMaster(
    mockReq({
      admin: MEASURER,
      body: { id: "BOX-ROLL", name: "Roll" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    mockRes()
  );
  assert.equal(injected.state.audit.length, beforeAudit);
  assert.equal(injected.state.history.length, 0);
  assert.equal(injected.state.packaging.size, 0);
});

test("eligibility listing returns real IDs and supports deactivation without guessing", async () => {
  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  const env = { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" };
  await savePackagingMaster(
    mockReq({ admin: MEASURER, body: { id: "BOX-ELIG", name: "Elig Box" }, env }),
    mockRes()
  );
  const upsertRes = mockRes();
  await upsertPackagingEligibility(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-ELIG" },
      body: { productId: 9101, variantId: 9201, packagingId: "BOX-ELIG", isDefault: true, status: "active" },
      env,
    }),
    upsertRes
  );
  assert.equal(upsertRes.body.backend, "mysql");
  const createdId = upsertRes.body.eligibility.id;
  assert.ok(Number(createdId) > 0);

  const listRes = mockRes();
  await listPackagingEligibility(
    mockReq({ admin: MEASURER, params: { id: "BOX-ELIG" }, env }),
    listRes
  );
  assert.equal(listRes.body.backend, "mysql");
  assert.equal(listRes.body.packagingId, "BOX-ELIG");
  assert.equal(listRes.body.items.length, 1);
  assert.equal(listRes.body.items[0].id, createdId);
  assert.equal(listRes.body.items[0].productId, 9101);
  assert.equal(listRes.body.items[0].variantId, 9201);

  const deact = mockRes();
  await deactivatePackagingEligibility(
    mockReq({
      admin: MEASURER,
      params: { eligibilityId: String(createdId) },
      env,
    }),
    deact
  );
  assert.equal(deact.body.eligibility.status, "inactive");

  const listAfter = mockRes();
  await listPackagingEligibility(
    mockReq({ admin: MEASURER, params: { id: "BOX-ELIG" }, env }),
    listAfter
  );
  assert.equal(listAfter.body.items[0].status, "inactive");
});

test("eligibility list is MySQL-only with no JSON fallback; missing packaging is 404", async () => {
  resetPackagingMysqlAdminServicesForTests();
  const disabled = mockRes();
  await listPackagingEligibility(
    mockReq({
      admin: MEASURER,
      params: { id: "BOX-X" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "false" },
    }),
    disabled
  );
  assert.equal(disabled.statusCode, 503);
  assert.equal(disabled.body.code, "PACKAGING_MYSQL_ADMIN_DISABLED");

  const injected = createInjectedMysql();
  setPackagingMysqlAdminServicesForTests(injected);
  const missing = mockRes();
  await listPackagingEligibility(
    mockReq({
      admin: MEASURER,
      params: { id: "MISSING-PKG" },
      env: { PACKAGING_MASTER_MYSQL_ADMIN_ENABLED: "1" },
    }),
    missing
  );
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.code, "PACKAGING_NOT_FOUND");
});

test("verify-only staff gains packaging read access without shipping manage middleware", () => {
  let next = false;
  requirePackagingReadAccess(
    mockReq({ admin: VERIFIER }),
    mockRes(),
    () => {
      next = true;
    }
  );
  assert.equal(next, true);

  let manageNext = false;
  const denied = mockRes();
  requirePackagingManageAccess(mockReq({ admin: VERIFIER }), denied, () => {
    manageNext = true;
  });
  assert.equal(manageNext, false);
  assert.equal(denied.statusCode, 403);
});
