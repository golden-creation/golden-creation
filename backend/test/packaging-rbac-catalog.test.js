import assert from "node:assert/strict";
import test from "node:test";
import {
  getAdminPermissionCatalog,
  normalizeAdminPermissions,
} from "../controllers/admin-modules.controller.js";
import {
  assertCanAssignPackagingVerifyPermission,
  assertCanVerifyPackaging,
  canAssignPackagingVerifyPermission,
  canReadPackagingAdmin,
  canVerifyPackaging,
} from "../services/packaging-master-permissions.js";
import {
  requirePackagingReadAccess,
  requirePackagingVerifyAccess,
} from "../controllers/packaging-master.controller.js";

test("packaging_verify is present in authoritative backend permission catalog", () => {
  const catalog = getAdminPermissionCatalog();
  const keys = catalog.map((item) => item.key);
  assert.ok(keys.includes("shipping"));
  assert.ok(keys.includes("packaging_verify"));
  assert.ok(keys.includes("users"));
});

test("packaging_verify survives backend permission normalization", () => {
  const normalized = normalizeAdminPermissions(["shipping", "packaging_verify", "dashboard"]);
  assert.ok(normalized.includes("packaging_verify"));
  assert.ok(normalized.includes("shipping"));
  assert.ok(normalized.includes("dashboard"));
});

test("unknown permission keys are still stripped; packaging_verify is not unknown", () => {
  const normalized = normalizeAdminPermissions(["shipping", "not_a_real_perm", "packaging_verify"]);
  assert.deepEqual(
    normalized.filter((key) => key === "not_a_real_perm"),
    []
  );
  assert.ok(normalized.includes("packaging_verify"));
});

test("unauthorized staff cannot grant packaging_verify", () => {
  const staff = { id: 10, role: "Staff", permissions: ["users", "shipping"] };
  assert.equal(canAssignPackagingVerifyPermission(staff), false);
  assert.throws(
    () => assertCanAssignPackagingVerifyPermission(staff, [], ["shipping", "packaging_verify"]),
    (error) => error.code === "PACKAGING_VERIFY_ASSIGN_DENIED"
  );
  assert.throws(
    () =>
      assertCanAssignPackagingVerifyPermission(
        staff,
        ["shipping", "packaging_verify"],
        ["shipping"]
      ),
    (error) => error.code === "PACKAGING_VERIFY_ASSIGN_DENIED"
  );
});

test("authorized Super Admin / Technical Developer may grant packaging_verify", () => {
  const superAdmin = { id: 1, role: "Super Admin", permissions: [] };
  const tech = { id: 2, role: "Technical Developer", permissions: ["shipping"] };
  assert.equal(canAssignPackagingVerifyPermission(superAdmin), true);
  assert.equal(canAssignPackagingVerifyPermission(tech), true);
  assert.equal(
    assertCanAssignPackagingVerifyPermission(superAdmin, [], ["packaging_verify"]),
    true
  );
  assert.equal(
    assertCanAssignPackagingVerifyPermission(tech, ["shipping"], ["shipping", "packaging_verify"]),
    true
  );
});

test("no-op packaging_verify assignment does not require grant privilege", () => {
  const staff = { id: 10, role: "Staff", permissions: ["users"] };
  assert.equal(
    assertCanAssignPackagingVerifyPermission(
      staff,
      ["shipping", "packaging_verify"],
      ["shipping", "packaging_verify"]
    ),
    true
  );
  assert.equal(assertCanAssignPackagingVerifyPermission(staff, ["shipping"], ["shipping"]), true);
});

test("Super Admin without explicit packaging_verify cannot verify", () => {
  const superAdmin = { id: 1, role: "Super Admin", permissions: [] };
  assert.equal(canVerifyPackaging(superAdmin), false);
  assert.throws(
    () => assertCanVerifyPackaging(superAdmin),
    (error) => error.code === "PACKAGING_VERIFY_DENIED"
  );
});

test("verify-only staff can read Packaging Master without shipping manage", () => {
  const verifier = { id: 22, role: "Staff", permissions: ["packaging_verify"] };
  assert.equal(canReadPackagingAdmin(verifier), true);
  assert.equal(canVerifyPackaging(verifier), true);

  const req = { admin: verifier };
  let nextCalled = false;
  requirePackagingReadAccess(req, { status: () => ({ json: () => {} }) }, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);

  let verifyNext = false;
  requirePackagingVerifyAccess(req, { status: () => ({ json: () => {} }) }, () => {
    verifyNext = true;
  });
  assert.equal(verifyNext, true);
});

test("staff without shipping or packaging_verify cannot read Packaging Master", () => {
  const staff = { id: 33, role: "Staff", permissions: ["orders"] };
  assert.equal(canReadPackagingAdmin(staff), false);
  const statuses = [];
  requirePackagingReadAccess(
    { admin: staff },
    {
      status(code) {
        statuses.push(code);
        return { json() {} };
      },
    },
    () => assert.fail("should not next")
  );
  assert.ok(statuses.includes(403));
});
