/**
 * Packaging Master Admin UI helpers (Step 353A — source only).
 *
 * Verification authority requires explicit `packaging_verify` on the session
 * permission list. Super Admin / Technical Developer role names never grant it.
 */

export const PACKAGING_PERMISSION_MANAGE = "shipping";
export const PACKAGING_PERMISSION_VERIFY = "packaging_verify";

export const PACKAGING_BACKEND_JSON = "json";
export const PACKAGING_BACKEND_MYSQL = "mysql";

const PRIVILEGED_ROLES = new Set(["super admin", "technical developer"]);
const CUSTOMER_ROLES = new Set(["customer", "user", "guest"]);

function roleName(admin = {}) {
  return String(admin?.role || "").trim().toLowerCase();
}

function permissionList(admin = {}) {
  return Array.isArray(admin?.permissions) ? admin.permissions.map((p) => String(p || "").trim()) : [];
}

export function isCustomerAdminActor(admin = {}) {
  const role = roleName(admin);
  if (!role && admin?.id == null && !permissionList(admin).length) return true;
  return CUSTOMER_ROLES.has(role) || Boolean(admin?.isCustomer) || Boolean(admin?.customerId);
}

/** Manage packaging definitions / eligibility (matches backend canManagePackaging). */
export function canManagePackagingUi(admin = {}) {
  if (isCustomerAdminActor(admin)) return false;
  if (PRIVILEGED_ROLES.has(roleName(admin))) return true;
  return permissionList(admin).includes(PACKAGING_PERMISSION_MANAGE);
}

/**
 * Verify/unverify — explicit packaging_verify only.
 * Do NOT infer from Super Admin or Technical Developer.
 */
export function canVerifyPackagingUi(admin = {}) {
  if (isCustomerAdminActor(admin)) return false;
  if (admin == null || (admin.id == null && !permissionList(admin).length && !roleName(admin))) {
    return false;
  }
  return permissionList(admin).includes(PACKAGING_PERMISSION_VERIFY);
}

/** UI hint: actor who last measured/updated should not approve their own work. */
export function isSelfVerificationAttempt(admin = {}, packaging = {}) {
  const actorId = admin?.id == null || admin?.id === "" ? null : Number(admin.id);
  const measuredBy =
    packaging?.updatedBy == null || packaging?.updatedBy === ""
      ? packaging?.updated_by == null || packaging?.updated_by === ""
        ? null
        : Number(packaging.updated_by)
      : Number(packaging.updatedBy);
  if (actorId == null || !Number.isFinite(actorId) || measuredBy == null || !Number.isFinite(measuredBy)) {
    return false;
  }
  return actorId === measuredBy;
}

export function resolvePackagingBackend(listResponse = {}) {
  const backend = String(listResponse?.backend || "").trim().toLowerCase();
  if (backend === PACKAGING_BACKEND_MYSQL) return PACKAGING_BACKEND_MYSQL;
  return PACKAGING_BACKEND_JSON;
}

export function isMysqlPackagingBackend(backend) {
  return String(backend || "").trim().toLowerCase() === PACKAGING_BACKEND_MYSQL;
}

export function packagingOperationalState(packaging = {}) {
  const status = String(packaging?.status || "").trim().toLowerCase();
  const measurement = String(packaging?.measurementStatus || packaging?.measurement_status || "")
    .trim()
    .toLowerCase();
  const checkoutEligible = Boolean(packaging?.checkoutEligible);

  if (measurement === "incomplete") {
    return { key: "incomplete", label: "Pending measurement", tone: "amber" };
  }
  if (measurement === "unverified") {
    return { key: "unverified", label: "Awaiting verification", tone: "amber" };
  }
  if (measurement === "verified" && status === "active") {
    return {
      key: checkoutEligible ? "checkout_ready" : "verified_active",
      label: checkoutEligible ? "Verified · active · checkout eligible" : "Verified · active",
      tone: "green",
    };
  }
  if (measurement === "verified" && status !== "active") {
    return { key: "verified_inactive", label: "Verified · inactive", tone: "slate" };
  }
  if (status === "inactive") {
    return { key: "inactive", label: "Inactive", tone: "slate" };
  }
  return { key: "unknown", label: `${status || "unknown"} / ${measurement || "unknown"}`, tone: "slate" };
}

export function emptyPackagingDraftForm() {
  return {
    id: "",
    name: "",
    innerLength: "",
    innerWidth: "",
    innerHeight: "",
    outerLength: "",
    outerWidth: "",
    outerHeight: "",
    emptyWeight: "",
    dimensionUnit: "cm",
    weightUnit: "g",
    status: "inactive",
    measurementStatus: "incomplete",
    notes: "",
    expectedRowVersion: "",
  };
}

export function packagingToForm(packaging = {}) {
  return {
    id: packaging.id || "",
    name: packaging.name || "",
    innerLength: packaging.innerLength ?? packaging.inner_length ?? "",
    innerWidth: packaging.innerWidth ?? packaging.inner_width ?? "",
    innerHeight: packaging.innerHeight ?? packaging.inner_height ?? "",
    outerLength: packaging.outerLength ?? packaging.outer_length ?? "",
    outerWidth: packaging.outerWidth ?? packaging.outer_width ?? "",
    outerHeight: packaging.outerHeight ?? packaging.outer_height ?? "",
    emptyWeight: packaging.emptyWeight ?? packaging.empty_weight ?? "",
    dimensionUnit: packaging.dimensionUnit || packaging.dimension_unit || "cm",
    weightUnit: packaging.weightUnit || packaging.weight_unit || "g",
    status: packaging.status || "inactive",
    measurementStatus: packaging.measurementStatus || packaging.measurement_status || "incomplete",
    notes: packaging.notes || "",
    expectedRowVersion: packaging.rowVersion ?? packaging.row_version ?? "",
  };
}

function optionalNumber(value) {
  if (value === "" || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
}

/** Payload for create draft / JSON save (never sends forged actor fields). */
export function buildCreateDraftPayload(form = {}) {
  return {
    id: String(form.id || "").trim().toUpperCase(),
    name: String(form.name || "").trim(),
    innerLength: optionalNumber(form.innerLength),
    innerWidth: optionalNumber(form.innerWidth),
    innerHeight: optionalNumber(form.innerHeight),
    outerLength: optionalNumber(form.outerLength),
    outerWidth: optionalNumber(form.outerWidth),
    outerHeight: optionalNumber(form.outerHeight),
    emptyWeight: optionalNumber(form.emptyWeight),
    dimensionUnit: form.dimensionUnit || "cm",
    weightUnit: form.weightUnit || "g",
    status: form.status || "inactive",
    notes: String(form.notes || "").trim(),
  };
}

/** JSON-mode save — measurementStatus only when caller is allowed to set verified. */
export function buildJsonSavePayload(form = {}, { canVerify = false } = {}) {
  const payload = {
    ...buildCreateDraftPayload(form),
    measurementStatus: form.measurementStatus || "incomplete",
  };
  if (!canVerify && String(payload.measurementStatus).toLowerCase() === "verified") {
    payload.measurementStatus = "unverified";
  }
  return payload;
}

export function buildMeasurementPayload(form = {}, packaging = {}) {
  const expectedRowVersion = form.expectedRowVersion ?? packaging.rowVersion ?? packaging.row_version;
  return {
    expectedRowVersion: expectedRowVersion === "" || expectedRowVersion == null ? undefined : Number(expectedRowVersion),
    measurements: {
      innerLength: optionalNumber(form.innerLength),
      innerWidth: optionalNumber(form.innerWidth),
      innerHeight: optionalNumber(form.innerHeight),
      outerLength: optionalNumber(form.outerLength),
      outerWidth: optionalNumber(form.outerWidth),
      outerHeight: optionalNumber(form.outerHeight),
      emptyWeight: optionalNumber(form.emptyWeight),
      dimensionUnit: form.dimensionUnit || "cm",
      weightUnit: form.weightUnit || "g",
      notes: String(form.notes || "").trim(),
    },
  };
}

export function buildRowVersionPayload(packaging = {}, extra = {}) {
  const expectedRowVersion = packaging.rowVersion ?? packaging.row_version;
  return {
    expectedRowVersion: expectedRowVersion == null || expectedRowVersion === "" ? undefined : Number(expectedRowVersion),
    ...extra,
  };
}

export function buildVerifyPayload(packaging = {}) {
  return buildRowVersionPayload(packaging, {
    expectedMeasurementVersion: packaging.measurementVersion ?? packaging.measurement_version,
  });
}

export function buildActivatePayload(packaging = {}) {
  return buildRowVersionPayload(packaging, {
    expectedMeasurementVersion: packaging.measurementVersion ?? packaging.measurement_version,
  });
}

function packagingNumber(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function packagingMeasurementsPresent(packaging = {}) {
  return [
    packaging.innerLength ?? packaging.inner_length,
    packaging.innerWidth ?? packaging.inner_width,
    packaging.innerHeight ?? packaging.inner_height,
    packaging.outerLength ?? packaging.outer_length,
    packaging.outerWidth ?? packaging.outer_width,
    packaging.outerHeight ?? packaging.outer_height,
    packaging.emptyWeight ?? packaging.empty_weight,
  ].every((value) => packagingNumber(value) != null);
}

export function packagingMeasurementsValid(packaging = {}) {
  if (!packagingMeasurementsPresent(packaging)) return false;
  const innerLength = packagingNumber(packaging.innerLength ?? packaging.inner_length);
  const innerWidth = packagingNumber(packaging.innerWidth ?? packaging.inner_width);
  const innerHeight = packagingNumber(packaging.innerHeight ?? packaging.inner_height);
  const outerLength = packagingNumber(packaging.outerLength ?? packaging.outer_length);
  const outerWidth = packagingNumber(packaging.outerWidth ?? packaging.outer_width);
  const outerHeight = packagingNumber(packaging.outerHeight ?? packaging.outer_height);
  const emptyWeight = packagingNumber(packaging.emptyWeight ?? packaging.empty_weight);
  if ([innerLength, innerWidth, innerHeight, outerLength, outerWidth, outerHeight, emptyWeight].some((value) => value <= 0)) {
    return false;
  }
  return innerLength <= outerLength && innerWidth <= outerWidth && innerHeight <= outerHeight;
}

export function activateControlBlockedReason(packaging = {}) {
  if (!packaging || !packaging.id) return "Select a packaging record first.";
  const measurement = String(packaging.measurementStatus || packaging.measurement_status || "")
    .trim()
    .toLowerCase();
  const status = String(packaging.status || "").trim().toLowerCase();
  if (!packagingMeasurementsPresent(packaging) || measurement === "incomplete") {
    return "Complete measurements are required before activation.";
  }
  if (!packagingMeasurementsValid(packaging)) {
    return "Measurements are invalid. Correct them before activation.";
  }
  if (measurement !== "verified") {
    return "Independent verification of the current measurement version is required before activation.";
  }
  if (!(packaging.verifiedBy ?? packaging.verified_by) || !(packaging.verifiedAt ?? packaging.verified_at)) {
    return "Verification is missing for the current measurement version.";
  }
  if (status === "active") {
    return "Packaging is already active.";
  }
  return null;
}

export function deactivateControlBlockedReason(packaging = {}) {
  if (!packaging || !packaging.id) return "Select a packaging record first.";
  const status = String(packaging.status || "").trim().toLowerCase();
  if (status !== "active") {
    return "Packaging is already inactive.";
  }
  return null;
}

export function buildEligibilityPayload(packagingId, form = {}) {
  const productId = Number(form.productId);
  const variantRaw = form.variantId;
  const variantId =
    variantRaw === "" || variantRaw == null ? null : Number(variantRaw);
  return {
    productId,
    variantId: Number.isFinite(variantId) && variantId > 0 ? variantId : null,
    packagingId,
    isDefault: form.isDefault !== false && form.isDefault !== "0",
    status: form.status || "active",
    notes: String(form.notes || "").trim(),
  };
}

/**
 * Map API errors into staff-facing copy. Never surfaces SQL/credentials.
 * Marks stale conflicts so the UI can reload.
 */
export function mapPackagingApiError(error = {}, { action = "" } = {}) {
  const status = Number(error?.status) || 0;
  const code = String(error?.code || "").trim();
  const raw = String(error?.message || "Request failed").trim();
  // Strip accidental credential-like fragments if a buggy backend ever leaked them.
  const message = raw
    .replace(/password\s*[:=]\s*\S+/gi, "[redacted]")
    .replace(/pwd\s*[:=]\s*\S+/gi, "[redacted]")
    .replace(/mysql:\/\/\S+/gi, "[redacted]");

  const base = {
    status,
    code,
    message,
    stale: false,
    reload: false,
    denyHardDelete: false,
    mysqlUnavailable: false,
    unauthorized: false,
    forbidden: false,
  };

  if (status === 401 || code.includes("AUTH")) {
    return { ...base, unauthorized: true, message: message || "Admin login required" };
  }
  if (status === 403 || code.endsWith("_DENIED") || code === "PACKAGING_SELF_VERIFY_DENIED") {
    let text = message;
    if (code === "PACKAGING_SELF_VERIFY_DENIED") {
      text = "You cannot verify measurements you submitted. Ask a different staff member with packaging_verify.";
    } else if (code === "PACKAGING_VERIFY_DENIED") {
      text = "Verification requires the explicit packaging_verify permission. Privileged roles alone are not enough.";
    } else if (!text) {
      text = "You do not have permission for this packaging action.";
    }
    return { ...base, forbidden: true, message: text };
  }
  if (status === 405 || code === "PACKAGING_DELETE_UNSUPPORTED") {
    return {
      ...base,
      denyHardDelete: true,
      message: "Hard delete is not supported in MySQL mode. Deactivate the packaging instead.",
    };
  }
  if (code === "PACKAGING_ALREADY_EXISTS" || /already exists/i.test(message)) {
    return {
      ...base,
      duplicate: true,
      stale: false,
      reload: false,
      message: message || "A packaging record with this ID already exists. Choose a different ID.",
    };
  }
  if (
    status === 409 ||
    code.includes("VERSION") ||
    code.includes("CONFLICT") ||
    code.includes("LOCKED") ||
    /row.?version|stale|conflict/i.test(message)
  ) {
    return {
      ...base,
      stale: true,
      reload: true,
      message:
        "This packaging record changed since you loaded it. Reloading the latest data — your edit was not saved.",
    };
  }
  if (status === 422 || status === 400) {
    const problems = Array.isArray(error?.problems) ? error.problems.filter(Boolean).join("; ") : "";
    return {
      ...base,
      message: problems ? `${message || "Validation failed"}: ${problems}` : message || "Validation failed",
    };
  }
  if (
    status === 503 ||
    code === "PACKAGING_MYSQL_ADMIN_DISABLED" ||
    code === "PACKAGING_MYSQL_ADMIN_UNAVAILABLE" ||
    code === "PACKAGING_REPOSITORY_UNAVAILABLE"
  ) {
    const mysqlDisabled = code === "PACKAGING_MYSQL_ADMIN_DISABLED";
    return {
      ...base,
      mysqlUnavailable: true,
      message: mysqlDisabled
        ? "MySQL Packaging Master admin is off. Measurement / verify / eligibility / history actions are unavailable. JSON list/save still works when the backend flag is OFF."
        : "Packaging Master MySQL admin is unavailable. There is no automatic JSON fallback for this action.",
    };
  }
  if (action) {
    return { ...base, message: message || `Packaging action failed (${action})` };
  }
  return base;
}

export function shouldShowMysqlWorkflowControls(backend) {
  return isMysqlPackagingBackend(backend);
}

export function shouldAllowHardDelete(backend) {
  return !isMysqlPackagingBackend(backend);
}

export function shouldShowVerifyControls({ admin, backend, packaging } = {}) {
  if (!canVerifyPackagingUi(admin)) return false;
  // In JSON mode verify is via save transition; still show guidance when canVerify.
  if (isMysqlPackagingBackend(backend)) return true;
  return Boolean(packaging);
}

export function verifyControlBlockedReason({ admin, packaging } = {}) {
  if (!canVerifyPackagingUi(admin)) {
    return "Requires explicit packaging_verify permission (role names do not grant verification).";
  }
  if (isSelfVerificationAttempt(admin, packaging)) {
    return "Self-verification is blocked. A different staff member must approve.";
  }
  return null;
}

export function emptyEligibilityForm() {
  return {
    productId: "",
    variantId: "",
    isDefault: true,
    status: "active",
    notes: "",
    eligibilityId: "",
  };
}

/** Page access: shipping manage OR packaging_verify (matches backend canReadPackagingAdmin for non-privileged). */
export function canAccessPackagingMasterPage(admin = {}) {
  return canManagePackagingUi(admin) || canVerifyPackagingUi(admin);
}

/** Verify-only staff: can verify but cannot manage shipping packaging writes. */
export function isPackagingVerifyOnlyUi(admin = {}) {
  return canVerifyPackagingUi(admin) && !canManagePackagingUi(admin);
}

/** Synchronous in-flight guard helpers for double-submit prevention (tests + UI). */
export function createSubmissionGuard() {
  let locked = false;
  return {
    tryAcquire() {
      if (locked) return false;
      locked = true;
      return true;
    },
    release() {
      locked = false;
    },
    isLocked() {
      return locked;
    },
  };
}
