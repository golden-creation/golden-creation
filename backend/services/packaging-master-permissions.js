/**
 * Packaging Master authorization (Steps 348 / 351A / 352B-1).
 *
 * shipping         — create/update packaging definitions + SKU eligibility
 * packaging_verify — mark measurement_status=verified / revoke verification
 *
 * Verification NEVER follows from Super Admin / Technical Developer role alone.
 * packaging_verify must be present on the authenticated admin permission list.
 *
 * Customers never receive these permissions and never select arbitrary packaging IDs.
 * Checkout must resolve packaging server-side from packaging_sku_eligibility only.
 *
 * Self-verification is denied unless PACKAGING_ALLOW_SELF_VERIFY=1 (explicit policy).
 */

export const PACKAGING_PERMISSION_MANAGE = "shipping";
export const PACKAGING_PERMISSION_VERIFY = "packaging_verify";

export const PACKAGING_MANAGE_ACTIONS = Object.freeze([
  "packaging.create",
  "packaging.update",
  "packaging.deactivate",
  "packaging.activate",
  "packaging.measure",
  "packaging.eligibility.upsert",
  "packaging.eligibility.deactivate",
]);

export const PACKAGING_VERIFY_ACTIONS = Object.freeze([
  "packaging.verify",
  "packaging.unverify",
]);

function roleName(admin = {}) {
  return String(admin.role || "").trim().toLowerCase();
}

function permissionList(admin = {}) {
  return Array.isArray(admin.permissions) ? admin.permissions : [];
}

export function isCustomerActor(actor = {}) {
  const role = roleName(actor);
  if (!role && !actor?.id && !permissionList(actor).length) return true;
  return (
    role === "customer" ||
    role === "user" ||
    role === "guest" ||
    Boolean(actor.isCustomer) ||
    Boolean(actor.customerId)
  );
}

export function canManagePackaging(admin = {}) {
  if (isCustomerActor(admin)) return false;
  const role = roleName(admin);
  // Ordinary packaging management may still use privileged roles or shipping.
  if (role === "super admin" || role === "technical developer") return true;
  return permissionList(admin).includes(PACKAGING_PERMISSION_MANAGE);
}

/**
 * Explicit packaging_verify only — role names never grant verification.
 */
export function canVerifyPackaging(admin = {}) {
  if (isCustomerActor(admin)) return false;
  if (!admin || (admin.id == null && !permissionList(admin).length && !roleName(admin))) {
    return false;
  }
  return permissionList(admin).includes(PACKAGING_PERMISSION_VERIFY);
}

/** Explicit policy gate — default deny self-verification. */
export function packagingSelfVerifyAllowed(env = process.env, policy = {}) {
  if (policy.allowSelfVerify === true) return true;
  if (policy.allowSelfVerify === false) return false;
  return String(env.PACKAGING_ALLOW_SELF_VERIFY || "") === "1";
}

export function assertCanManagePackaging(admin = {}, action = "packaging.update") {
  if (isCustomerActor(admin)) {
    const error = new Error("Customers cannot write Packaging Master records");
    error.code = "PACKAGING_CUSTOMER_WRITE_DENIED";
    error.action = action;
    throw error;
  }
  if (!canManagePackaging(admin)) {
    const error = new Error("Packaging manage permission required");
    error.code = "PACKAGING_MANAGE_DENIED";
    error.action = action;
    throw error;
  }
  return true;
}

export function assertCanVerifyPackaging(admin = {}, action = "packaging.verify") {
  if (isCustomerActor(admin)) {
    const error = new Error("Customers cannot verify Packaging Master measurements");
    error.code = "PACKAGING_CUSTOMER_WRITE_DENIED";
    error.action = action;
    throw error;
  }
  if (!admin || admin.id == null || admin.id === "") {
    const error = new Error("Verifier admin id is required");
    error.code = "PACKAGING_VERIFIER_ID_REQUIRED";
    error.action = action;
    throw error;
  }
  if (!canVerifyPackaging(admin)) {
    const error = new Error("packaging_verify permission required");
    error.code = "PACKAGING_VERIFY_DENIED";
    error.action = action;
    throw error;
  }
  return true;
}

/**
 * Separate verifier rule: actor who last measured/updated cannot verify
 * unless an approved self-verify policy is enabled.
 */
export function assertNotSelfVerification({
  admin = {},
  measuredByAdminId = null,
  updatedByAdminId = null,
  env = process.env,
  policy = {},
} = {}) {
  assertCanVerifyPackaging(admin, "packaging.verify");
  if (packagingSelfVerifyAllowed(env, policy)) return true;

  const actorId = Number(admin.id);
  if (!Number.isSafeInteger(actorId) || actorId < 1) {
    const error = new Error("Verifier admin id is required");
    error.code = "PACKAGING_VERIFIER_ID_REQUIRED";
    throw error;
  }

  const priorIds = [measuredByAdminId, updatedByAdminId]
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value >= 1);

  if (priorIds.includes(actorId)) {
    const error = new Error(
      "Self-verification is not permitted without PACKAGING_ALLOW_SELF_VERIFY policy"
    );
    error.code = "PACKAGING_SELF_VERIFY_DENIED";
    throw error;
  }
  return true;
}

/**
 * JSON-store verification transitions must use the same packaging_verify gate.
 * Call when measurementStatus changes to/from verified on the local admin save path.
 */
export function assertPackagingVerificationTransitionAllowed({
  admin = {},
  previousMeasurementStatus = null,
  nextMeasurementStatus = null,
} = {}) {
  const wasVerified = String(previousMeasurementStatus || "").trim().toLowerCase() === "verified";
  const isVerified = String(nextMeasurementStatus || "").trim().toLowerCase() === "verified";
  if (wasVerified === isVerified) return true;
  assertCanVerifyPackaging(admin, isVerified ? "packaging.verify" : "packaging.unverify");
  return true;
}

/**
 * Grant/revoke of packaging_verify on staff/role records.
 * Verification still requires the explicit permission on the actor — this gate only
 * controls who may assign that permission through RBAC APIs.
 * Super Admin / Technical Developer may assign; ordinary staff with `users` may not.
 */
export function canAssignPackagingVerifyPermission(admin = {}) {
  if (isCustomerActor(admin)) return false;
  const role = roleName(admin);
  return role === "super admin" || role === "technical developer";
}

export function packagingVerifyAssignmentChanged(previousPermissions = [], nextPermissions = []) {
  const prevHad = permissionList({ permissions: previousPermissions }).includes(PACKAGING_PERMISSION_VERIFY);
  const nextHas = permissionList({ permissions: nextPermissions }).includes(PACKAGING_PERMISSION_VERIFY);
  return prevHad !== nextHas;
}

export function assertCanAssignPackagingVerifyPermission(
  admin = {},
  previousPermissions = [],
  nextPermissions = []
) {
  if (!packagingVerifyAssignmentChanged(previousPermissions, nextPermissions)) return true;
  if (!canAssignPackagingVerifyPermission(admin)) {
    const error = new Error(
      "Only Super Admin or Technical Developer may grant or revoke packaging_verify"
    );
    error.code = "PACKAGING_VERIFY_ASSIGN_DENIED";
    throw error;
  }
  return true;
}

/** Read access for Packaging Master list/detail/history/audit (shipping manage or verify). */
export function canReadPackagingAdmin(admin = {}) {
  if (isCustomerActor(admin)) return false;
  return canManagePackaging(admin) || canVerifyPackaging(admin);
}

export function assertCanReadPackagingAdmin(admin = {}, action = "packaging.read") {
  if (!canReadPackagingAdmin(admin)) {
    const error = new Error("Packaging Master read permission required");
    error.code = "PACKAGING_READ_DENIED";
    error.action = action;
    throw error;
  }
  return true;
}
