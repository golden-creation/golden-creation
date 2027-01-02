import assert from "node:assert/strict";
import test from "node:test";
import {
  activateControlBlockedReason,
  deactivateControlBlockedReason,
  buildActivatePayload,
  buildCreateDraftPayload,
  buildEligibilityPayload,
  buildJsonSavePayload,
  buildMeasurementPayload,
  buildVerifyPayload,
  packagingMeasurementsPresent,
  packagingMeasurementsValid,
  canAccessPackagingMasterPage,
  canManagePackagingUi,
  canVerifyPackagingUi,
  createSubmissionGuard,
  isMysqlPackagingBackend,
  isPackagingVerifyOnlyUi,
  isSelfVerificationAttempt,
  mapPackagingApiError,
  packagingOperationalState,
  resolvePackagingBackend,
  shouldAllowHardDelete,
  shouldShowMysqlWorkflowControls,
  shouldShowVerifyControls,
  verifyControlBlockedReason,
} from "./packagingMasterUi.js";

const measurer = { id: 101, name: "Measurer", role: "Staff", permissions: ["shipping"] };
const verifier = { id: 202, name: "Verifier", role: "Staff", permissions: ["shipping", "packaging_verify"] };
const both = { id: 303, name: "Both", role: "Staff", permissions: ["shipping", "packaging_verify"] };
const superNoVerify = { id: 1, name: "Boss", role: "Super Admin", permissions: [] };
const techNoVerify = { id: 2, name: "Dev", role: "Technical Developer", permissions: ["shipping"] };
const customer = { id: 9, role: "customer", permissions: [] };

test("create draft payload never includes forged actor fields", () => {
  const payload = buildCreateDraftPayload({
    id: "pkg353a-box",
    name: "Box",
    outerLength: "10",
    outerWidth: "8",
    outerHeight: "4",
    emptyWeight: "50",
    role: "Super Admin",
    permissions: ["packaging_verify"],
    admin: { id: 999 },
  });
  assert.equal(payload.id, "PKG353A-BOX");
  assert.equal(payload.name, "Box");
  assert.equal(payload.outerLength, 10);
  assert.equal(payload.status, "inactive");
  assert.equal("role" in payload, false);
  assert.equal("permissions" in payload, false);
  assert.equal("admin" in payload, false);
});

test("measurement submission payload carries expectedRowVersion separately from approval", () => {
  const payload = buildMeasurementPayload(
    {
      outerLength: "12",
      outerWidth: "9",
      outerHeight: "5",
      emptyWeight: "40",
      expectedRowVersion: "3",
      notes: "remeasure",
    },
    { rowVersion: 2 }
  );
  assert.equal(payload.expectedRowVersion, 3);
  assert.equal(payload.measurements.outerLength, 12);
  assert.equal(payload.measurements.notes, "remeasure");
  assert.equal("measurementStatus" in payload, false);
  assert.equal("verified" in payload.measurements, false);
});

test("authorized verification payload uses row and measurement versions", () => {
  const payload = buildVerifyPayload({
    id: "PKG1",
    rowVersion: 4,
    measurementVersion: 2,
    updatedBy: 101,
  });
  assert.equal(payload.expectedRowVersion, 4);
  assert.equal(payload.expectedMeasurementVersion, 2);
  assert.equal(canVerifyPackagingUi(verifier), true);
  assert.equal(verifyControlBlockedReason({ admin: verifier, packaging: { updatedBy: 101 } }), null);
});

test("activate payload and UI guardrails mirror verification requirements", () => {
  const measured = {
    id: "PKG-ACT",
    rowVersion: 3,
    measurementVersion: 2,
    status: "inactive",
    measurementStatus: "unverified",
    innerLength: 10,
    innerWidth: 8,
    innerHeight: 4,
    outerLength: 12,
    outerWidth: 10,
    outerHeight: 6,
    emptyWeight: 50,
  };
  assert.equal(buildActivatePayload(measured).expectedMeasurementVersion, 2);
  assert.equal(activateControlBlockedReason(measured), null);

  const verified = {
    ...measured,
    measurementStatus: "verified",
    verifiedBy: 202,
    verifiedAt: "2026-01-01T00:00:00.000Z",
  };
  assert.equal(activateControlBlockedReason(verified), null);

  const active = { ...verified, status: "active" };
  assert.match(activateControlBlockedReason(active), /already active/i);

  const invalid = { ...measured, innerLength: 20 };
  assert.equal(packagingMeasurementsValid(invalid), false);
  assert.match(activateControlBlockedReason(invalid), /invalid/i);

  const incomplete = { id: "PKG-ACT", measurementStatus: "incomplete", status: "inactive" };
  assert.equal(packagingMeasurementsPresent(incomplete), false);
  assert.match(activateControlBlockedReason(incomplete), /complete measurements/i);
});

test("deactivate is blocked when packaging is already inactive", () => {
  assert.match(
    deactivateControlBlockedReason({ id: "PKG-ACT", status: "inactive" }),
    /already inactive/i
  );
  assert.equal(
    deactivateControlBlockedReason({ id: "PKG-ACT", status: "active" }),
    null
  );
});

test("unauthorized verification — shipping-only and privileged roles without packaging_verify", () => {
  assert.equal(canVerifyPackagingUi(measurer), false);
  assert.equal(canVerifyPackagingUi(superNoVerify), false);
  assert.equal(canVerifyPackagingUi(techNoVerify), false);
  assert.equal(canManagePackagingUi(superNoVerify), true);
  assert.equal(canManagePackagingUi(measurer), true);
  assert.match(
    verifyControlBlockedReason({ admin: superNoVerify, packaging: { updatedBy: 99 } }),
    /packaging_verify/
  );
  assert.equal(
    shouldShowVerifyControls({ admin: superNoVerify, backend: "mysql", packaging: { id: "X" } }),
    false
  );
  assert.equal(
    shouldShowVerifyControls({ admin: verifier, backend: "mysql", packaging: { id: "X" } }),
    true
  );
});

test("self-verification denial is detected in UI helpers", () => {
  assert.equal(isSelfVerificationAttempt(both, { updatedBy: 303 }), true);
  assert.equal(isSelfVerificationAttempt(verifier, { updatedBy: 303 }), false);
  assert.match(
    verifyControlBlockedReason({ admin: both, packaging: { updatedBy: 303 } }),
    /Self-verification/
  );
});

test("stale row_version conflict maps to reload guidance without silent overwrite", () => {
  const mapped = mapPackagingApiError({
    status: 409,
    code: "PACKAGING_ROW_VERSION_CONFLICT",
    message: "row version conflict",
  });
  assert.equal(mapped.stale, true);
  assert.equal(mapped.reload, true);
  assert.match(mapped.message, /not saved|Reloading|changed/i);
});

test("duplicate 409 ALREADY_EXISTS is not treated as stale row_version", () => {
  const mapped = mapPackagingApiError({
    status: 409,
    code: "PACKAGING_ALREADY_EXISTS",
    message: "Packaging BOX already exists",
  });
  assert.equal(mapped.duplicate, true);
  assert.equal(mapped.stale, false);
  assert.equal(mapped.reload, false);
  assert.match(mapped.message, /already exists/i);
  assert.doesNotMatch(mapped.message, /Reloading the latest data/i);
});

test("submission guard blocks double submit until release", () => {
  const guard = createSubmissionGuard();
  assert.equal(guard.tryAcquire(), true);
  assert.equal(guard.tryAcquire(), false);
  assert.equal(guard.isLocked(), true);
  guard.release();
  assert.equal(guard.tryAcquire(), true);
  guard.release();
});

test("packaging readiness panel exposes measurement workbook export and preview import", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../components/packaging/PackagingReadinessPanel.jsx", import.meta.url), "utf8");
  assert.match(source, /Export measurement workbook/);
  assert.match(source, /Confirm staff measurement import/);
  assert.match(source, /readSpreadsheetRows/);
  assert.match(source, /downloadSampleWorkbook/);
  assert.match(source, /confirm: false/);
});

test("standalone Packaging Master menu is removed and packaging config lives in Shipping Settings", async () => {
  const fs = await import("node:fs");
  const sidebar = fs.readFileSync(new URL("../components/Sidebar.jsx", import.meta.url), "utf8");
  const shipping = fs.readFileSync(new URL("../pages/ShippingManagement.jsx", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../App.jsx", import.meta.url), "utf8");
  assert.equal(sidebar.includes("Packaging Master"), false);
  assert.equal(sidebar.includes("/packaging-master"), false);
  assert.match(shipping, /Common packaging/);
  assert.match(shipping, /Checkout packaging allowance/);
  assert.match(shipping, /savePackagingAllowance/);
  assert.match(shipping, /PackagingMasterPanel/);
  assert.match(shipping, /mode="settings"/);
  assert.equal(shipping.includes("Verify measurements"), false);
  assert.match(app, /path="\/packaging-master"/);
  assert.match(app, /Navigate to="\/shipping"/);
});

test("verify-only staff can access Packaging Master page without shipping", () => {
  const verifierOnly = { id: 202, role: "Staff", permissions: ["packaging_verify"] };
  assert.equal(canAccessPackagingMasterPage(verifierOnly), true);
  assert.equal(isPackagingVerifyOnlyUi(verifierOnly), true);
  assert.equal(canManagePackagingUi(verifierOnly), false);
  assert.equal(canVerifyPackagingUi(verifierOnly), true);

  const shippingOnly = { id: 101, role: "Staff", permissions: ["shipping"] };
  assert.equal(canAccessPackagingMasterPage(shippingOnly), true);
  assert.equal(isPackagingVerifyOnlyUi(shippingOnly), false);

  const neither = { id: 9, role: "Staff", permissions: ["orders"] };
  assert.equal(canAccessPackagingMasterPage(neither), false);
});

test("product/variant eligibility payload", () => {
  const productDefault = buildEligibilityPayload("PKG353A", {
    productId: "9101",
    variantId: "",
    isDefault: true,
  });
  assert.deepEqual(productDefault, {
    productId: 9101,
    variantId: null,
    packagingId: "PKG353A",
    isDefault: true,
    status: "active",
    notes: "",
  });
  const variant = buildEligibilityPayload("PKG353A", { productId: "9101", variantId: "9201" });
  assert.equal(variant.variantId, 9201);
});

test("inactive and unverified operational states are distinct", () => {
  assert.equal(packagingOperationalState({ status: "inactive", measurementStatus: "incomplete" }).key, "incomplete");
  assert.equal(packagingOperationalState({ status: "inactive", measurementStatus: "unverified" }).key, "measured_inactive");
  assert.equal(
    packagingOperationalState({ status: "active", measurementStatus: "verified", checkoutEligible: true }).key,
    "checkout_ready"
  );
  assert.equal(
    packagingOperationalState({ status: "inactive", measurementStatus: "verified" }).key,
    "measured_inactive"
  );
});

test("backend unavailable and flag-OFF compatibility", () => {
  assert.equal(resolvePackagingBackend({ backend: "json" }), "json");
  assert.equal(resolvePackagingBackend({ backend: "mysql" }), "mysql");
  assert.equal(isMysqlPackagingBackend("json"), false);
  assert.equal(shouldShowMysqlWorkflowControls("json"), false);
  assert.equal(shouldAllowHardDelete("json"), true);
  assert.equal(shouldAllowHardDelete("mysql"), false);

  const disabled = mapPackagingApiError({
    status: 503,
    code: "PACKAGING_MYSQL_ADMIN_DISABLED",
    message: "disabled",
  });
  assert.equal(disabled.mysqlUnavailable, true);
  assert.match(disabled.message, /flag is OFF|MySQL Packaging Master admin is off/i);
  assert.doesNotMatch(disabled.message, /JSON fallback/i);

  const unavailable = mapPackagingApiError({
    status: 503,
    code: "PACKAGING_MYSQL_ADMIN_UNAVAILABLE",
    message: "pool missing",
  });
  assert.equal(unavailable.mysqlUnavailable, true);
  assert.match(unavailable.message, /no automatic JSON fallback/i);
});

test("audit/history read-only behavior — errors never invent write success", () => {
  for (const status of [401, 403, 405, 409, 422, 503]) {
    const mapped = mapPackagingApiError({ status, code: `E${status}`, message: `status-${status}` });
    assert.equal(/verified successfully|eligibility saved|packaging saved successfully/i.test(mapped.message), false);
    assert.ok(mapped.status === status);
  }
  const denyDelete = mapPackagingApiError({
    status: 405,
    code: "PACKAGING_DELETE_UNSUPPORTED",
    message: "no delete",
  });
  assert.equal(denyDelete.denyHardDelete, true);
  assert.match(denyDelete.message, /Deactivate|not supported/i);
});

test("JSON save strips verified without packaging_verify", () => {
  const stripped = buildJsonSavePayload(
    { id: "A", name: "Box", measurementStatus: "verified", outerLength: 1, outerWidth: 1, outerHeight: 1, emptyWeight: 1 },
    { canVerify: false }
  );
  assert.equal(stripped.measurementStatus, "unverified");
  const kept = buildJsonSavePayload(
    { id: "A", name: "Box", measurementStatus: "verified", outerLength: 1, outerWidth: 1, outerHeight: 1, emptyWeight: 1 },
    { canVerify: true }
  );
  assert.equal(kept.measurementStatus, "verified");
});

test("customer actors cannot manage or verify", () => {
  assert.equal(canManagePackagingUi(customer), false);
  assert.equal(canVerifyPackagingUi(customer), false);
});

test("credential-like fragments are redacted from error messages", () => {
  const mapped = mapPackagingApiError({
    status: 500,
    message: "fail password=secret123 mysql://user:pass@host/db",
  });
  assert.doesNotMatch(mapped.message, /secret123/);
  assert.doesNotMatch(mapped.message, /user:pass/);
  assert.match(mapped.message, /\[redacted\]/);
});

/**
 * Mock API orchestration — no network, no database.
 * Exercises UI decision helpers against a fake Packaging Master store.
 */
test("mock API workflow: draft → measure → deny self-verify → authorize verify → eligibility → flag-OFF", async () => {
  const store = {
    backend: "mysql",
    items: new Map(),
    history: [],
    audit: [],
    eligibility: [],
  };

  async function mockSave(payload) {
    const id = payload.id;
    const row = {
      ...payload,
      measurementStatus: "incomplete",
      measurementVersion: 1,
      rowVersion: 1,
      updatedBy: measurer.id,
      status: "inactive",
    };
    store.items.set(id, row);
    store.audit.push({ actionName: "packaging.create", packagingId: id, readOnly: true });
    return { packaging: row, backend: "mysql", checkoutEligible: false };
  }

  async function mockMeasure(id, payload, actor) {
    const current = store.items.get(id);
    if (Number(payload.expectedRowVersion) !== Number(current.rowVersion)) {
      const err = new Error("row version conflict");
      err.status = 409;
      err.code = "PACKAGING_ROW_VERSION_CONFLICT";
      throw err;
    }
    const next = {
      ...current,
      ...payload.measurements,
      measurementStatus: "unverified",
      measurementVersion: current.measurementVersion + 1,
      rowVersion: current.rowVersion + 1,
      updatedBy: actor.id,
    };
    store.items.set(id, next);
    store.history.push({ packagingId: id, action: "measured", readOnly: true });
    store.audit.push({ actionName: "packaging.measure", packagingId: id, readOnly: true });
    return { packaging: next, backend: "mysql" };
  }

  async function mockVerify(id, payload, actor) {
    if (!canVerifyPackagingUi(actor)) {
      const err = new Error("packaging_verify permission required");
      err.status = 403;
      err.code = "PACKAGING_VERIFY_DENIED";
      throw err;
    }
    const current = store.items.get(id);
    if (isSelfVerificationAttempt(actor, current)) {
      const err = new Error("self verify denied");
      err.status = 403;
      err.code = "PACKAGING_SELF_VERIFY_DENIED";
      throw err;
    }
    if (Number(payload.expectedRowVersion) !== Number(current.rowVersion)) {
      const err = new Error("stale");
      err.status = 409;
      err.code = "PACKAGING_ROW_VERSION_CONFLICT";
      throw err;
    }
    const next = { ...current, measurementStatus: "verified", rowVersion: current.rowVersion + 1, verifiedBy: actor.id };
    store.items.set(id, next);
    store.audit.push({ actionName: "packaging.verify", packagingId: id, readOnly: true });
    return { packaging: next, backend: "mysql", checkoutEligible: false };
  }

  const created = await mockSave(buildCreateDraftPayload({ id: "PKG353A-MOCK", name: "Mock Box" }));
  assert.equal(created.packaging.measurementStatus, "incomplete");

  const measured = await mockMeasure(
    "PKG353A-MOCK",
    buildMeasurementPayload(
      {
        outerLength: 10,
        outerWidth: 8,
        outerHeight: 4,
        emptyWeight: 50,
        expectedRowVersion: created.packaging.rowVersion,
      },
      created.packaging
    ),
    measurer
  );
  assert.equal(measured.packaging.measurementStatus, "unverified");

  await assert.rejects(
    () => mockVerify("PKG353A-MOCK", buildVerifyPayload(measured.packaging), measurer),
    (error) => error.code === "PACKAGING_VERIFY_DENIED"
  );
  await assert.rejects(
    () => mockVerify("PKG353A-MOCK", buildVerifyPayload(measured.packaging), superNoVerify),
    (error) => error.code === "PACKAGING_VERIFY_DENIED"
  );

  // Remeasure as dual-permission actor, then self-verify must fail.
  const measuredByBoth = await mockMeasure(
    "PKG353A-MOCK",
    buildMeasurementPayload(
      {
        outerLength: 11,
        outerWidth: 8,
        outerHeight: 4,
        emptyWeight: 50,
        expectedRowVersion: measured.packaging.rowVersion,
      },
      measured.packaging
    ),
    both
  );
  await assert.rejects(
    () => mockVerify("PKG353A-MOCK", buildVerifyPayload(measuredByBoth.packaging), both),
    (error) => error.code === "PACKAGING_SELF_VERIFY_DENIED"
  );

  const stale = mapPackagingApiError(
    await mockVerify(
      "PKG353A-MOCK",
      buildVerifyPayload({ ...measuredByBoth.packaging, rowVersion: 1 }),
      verifier
    ).catch((e) => e)
  );
  assert.equal(stale.stale, true);

  const verified = await mockVerify("PKG353A-MOCK", buildVerifyPayload(measuredByBoth.packaging), verifier);
  assert.equal(verified.packaging.measurementStatus, "verified");

  store.eligibility.push(buildEligibilityPayload("PKG353A-MOCK", { productId: "9101", variantId: "9201" }));
  assert.equal(store.eligibility[0].variantId, 9201);

  assert.equal(
    packagingOperationalState({ status: "inactive", measurementStatus: "verified" }).key,
    "measured_inactive"
  );

  // History/audit remain append-only in the mock (UI treats as read-only).
  assert.equal(store.history.every((row) => row.readOnly), true);
  assert.equal(store.audit.every((row) => row.readOnly), true);

  // Flag OFF: MySQL controls hidden; hard delete allowed only in JSON mode.
  assert.equal(shouldShowMysqlWorkflowControls("json"), false);
  assert.equal(shouldAllowHardDelete("json"), true);
  const unavailable = mapPackagingApiError({
    status: 503,
    code: "PACKAGING_MYSQL_ADMIN_DISABLED",
  });
  assert.equal(unavailable.mysqlUnavailable, true);
});
