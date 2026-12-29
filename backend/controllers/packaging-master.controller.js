/**
 * Packaging Master admin API (Step 352A).
 * Default: local JSON store (PACKAGING_MASTER_MYSQL_ADMIN_ENABLED off).
 * When flag ON: MySQL repository/write service only — no JSON fallback.
 */

import {
  createFilePackagingStore,
  createMemoryPackagingStore,
  getSharedPackagingStore,
  setSharedPackagingStore,
} from "../services/packaging-master-store.js";
import {
  listCheckoutEligiblePackaging,
  packagingAllowsCheckoutQuote,
} from "../services/packaging-master.js";
import { packagingMasterMysqlAdminEnabled } from "../services/packaging-master-admin-flag.js";
import { resolvePackagingMysqlAdminServices } from "../services/packaging-master-mysql-admin.js";
import {
  applyFitGatedBulkAssignment,
  loadPackagingReadinessReport,
} from "../services/packaging-readiness.js";
import {
  applyMeasurementWorkbookImport,
  buildMeasurementWorkbookRows,
  MEASUREMENT_WORKBOOK_HEADERS,
} from "../services/packaging-measurement-workbook.js";
import {
  assertCanManagePackaging,
  assertCanReadPackagingAdmin,
  assertCanVerifyPackaging,
  assertPackagingVerificationTransitionAllowed,
  canManagePackaging,
  canReadPackagingAdmin,
  canVerifyPackaging,
  isCustomerActor,
} from "../services/packaging-master-permissions.js";

function store() {
  return getSharedPackagingStore();
}

export function setPackagingMasterStoreForTests(nextStore) {
  setSharedPackagingStore(nextStore || createMemoryPackagingStore([]));
}

export function resetPackagingMasterStoreForTests() {
  setSharedPackagingStore(createFilePackagingStore());
}

function mysqlEnabled(req) {
  return packagingMasterMysqlAdminEnabled(req?.packagingEnv || process.env);
}

/** Actor is always taken from authenticated admin session — never from request body. */
export function packagingActorFromRequest(req) {
  const admin = req?.admin || {};
  return {
    id: admin.id,
    name: admin.name || admin.email || null,
    email: admin.email || null,
    role: admin.role || null,
    permissions: Array.isArray(admin.permissions) ? admin.permissions : [],
  };
}

function safeClientMessage(error) {
  const code = String(error?.code || "");
  if (code === "PACKAGING_MYSQL_ADMIN_UNAVAILABLE" || code === "PACKAGING_REPOSITORY_UNAVAILABLE") {
    return "Packaging Master database is unavailable";
  }
  if (code === "PACKAGING_MYSQL_ADMIN_DISABLED") {
    return "Packaging Master MySQL admin is disabled";
  }
  if (code === "PACKAGING_AUDIT_WRITE_FAILED") {
    return "Packaging audit write failed; change was not saved";
  }
  if (code === "PACKAGING_CUSTOMER_WRITE_DENIED") {
    return "Customers cannot modify Packaging Master";
  }
  if (code.endsWith("_DENIED")) {
    return "You do not have permission for this Packaging Master action";
  }
  const message = String(error?.message || "Packaging Master request failed");
  // Never leak SQL, credentials, or connection strings.
  if (/password|ECONN|ER_|SQLSYNTAX|access denied|mysql|mariadb|\/gc-|127\.0\.0\.1/i.test(message)) {
    return "Packaging Master request failed";
  }
  return message.slice(0, 240);
}

export function packagingHttpStatus(error) {
  const code = String(error?.code || "");
  if (code.includes("CUSTOMER") || code.endsWith("_DENIED") || code === "PACKAGING_SELF_VERIFY_DENIED") {
    return 403;
  }
  if (code.includes("NOT_FOUND")) return 404;
  if (
    code.includes("CONFLICT") ||
    code.includes("VERSION") ||
    code.includes("LOCKED") ||
    code.includes("ALREADY") ||
    code === "PACKAGING_VERIFICATION_STALE"
  ) {
    return 409;
  }
  if (
    code.includes("INVALID") ||
    code.includes("INCOMPLETE") ||
    code.includes("MISMATCH") ||
    code.includes("REQUIRED") ||
    code === "PACKAGING_STATUS_INVALID" ||
    code === "PACKAGING_NOT_VERIFIED"
  ) {
    return 400;
  }
  if (
    code.includes("UNAVAILABLE") ||
    code.includes("DISABLED") ||
    code === "PACKAGING_AUDIT_WRITE_FAILED" ||
    code === "PACKAGING_WRITE_FAILED"
  ) {
    return 503;
  }
  return 500;
}

function sendError(res, error) {
  const status = packagingHttpStatus(error);
  return res.status(status).json({
    message: safeClientMessage(error),
    code: error?.code || "PACKAGING_ERROR",
  });
}

export function requirePackagingVerifyAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  if (isCustomerActor(req.admin)) {
    return res.status(403).json({ message: "Customers cannot verify Packaging Master" });
  }
  try {
    assertCanVerifyPackaging(packagingActorFromRequest(req), "packaging.verify");
    return next();
  } catch (error) {
    return sendError(res, error);
  }
}

export function requirePackagingManageAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  if (isCustomerActor(req.admin)) {
    return res.status(403).json({ message: "Customers cannot modify Packaging Master" });
  }
  try {
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.update");
    return next();
  } catch (error) {
    return sendError(res, error);
  }
}

/** List/detail/history/audit — shipping manage OR explicit packaging_verify. */
export function requirePackagingReadAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  if (isCustomerActor(req.admin)) {
    return res.status(403).json({ message: "Customers cannot access Packaging Master" });
  }
  try {
    assertCanReadPackagingAdmin(packagingActorFromRequest(req), "packaging.read");
    return next();
  } catch (error) {
    return sendError(res, error);
  }
}

async function mysqlServices(req) {
  return resolvePackagingMysqlAdminServices(req?.packagingEnv || process.env);
}

function mysqlDisabledResponse(res) {
  return res.status(503).json({
    message: "Packaging Master MySQL admin is disabled",
    code: "PACKAGING_MYSQL_ADMIN_DISABLED",
  });
}

/* ---------------- JSON path (flag OFF) ---------------- */

export async function listPackagingMaster(req, res) {
  try {
    if (mysqlEnabled(req)) {
      const { reads } = await mysqlServices(req);
      const listed = await reads.listAllPackaging();
      return res.json({
        items: listed,
        eligibleForCheckout: listCheckoutEligiblePackaging(listed),
        autoSelectEnabled: false,
        backend: "mysql",
        note: "MySQL Packaging Master — manual eligibility only; customers never select packaging IDs.",
      });
    }
    const items = await store().list();
    return res.json({
      items,
      eligibleForCheckout: listCheckoutEligiblePackaging(items),
      autoSelectEnabled: false,
      backend: "json",
      note: "Manual packaging selection only. Local file store — not production MySQL.",
    });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function getPackagingMaster(req, res) {
  try {
    if (mysqlEnabled(req)) {
      const { reads } = await mysqlServices(req);
      const item = await reads.getPackagingById(req.params.id);
      if (!item) return res.status(404).json({ message: "Packaging definition was not found", code: "PACKAGING_NOT_FOUND" });
      return res.json({
        packaging: item,
        checkoutEligible: packagingAllowsCheckoutQuote(item).ok,
        backend: "mysql",
      });
    }
    const item = await store().get(req.params.id);
    if (!item) return res.status(404).json({ message: "Packaging definition was not found" });
    return res.json({ packaging: item, checkoutEligible: packagingAllowsCheckoutQuote(item).ok, backend: "json" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function savePackagingMaster(req, res) {
  try {
    if (mysqlEnabled(req)) {
      assertCanManagePackaging(packagingActorFromRequest(req), "packaging.create");
      const { write, reads } = await mysqlServices(req);
      const body = { ...(req.body || {}) };
      // Ignore forged actor/role fields from clients.
      delete body.role;
      delete body.permissions;
      delete body.admin;
      delete body.actor;
      if (req.params?.id && !body.id) body.id = req.params.id;
      const existing = body.id ? await reads.getPackagingById(body.id) : null;
      const actor = packagingActorFromRequest(req);
      let result;
      if (!existing) {
        result = await write.createDraft({ packaging: body, actor });
      } else {
        result = await write.updateUnverifiedPackaging({
          packagingId: body.id,
          expectedRowVersion: body.expectedRowVersion ?? body.rowVersion,
          patch: body,
          actor,
        });
      }
      return res.status(existing ? 200 : 201).json({
        packaging: result.packaging,
        checkoutEligible: result.checkoutEligible,
        invalidatesQuotes: result.invalidatesQuotes,
        backend: "mysql",
      });
    }
    const body = { ...(req.body || {}) };
    // Ignore forged actor/role fields — verification authority is session-only.
    delete body.role;
    delete body.permissions;
    delete body.admin;
    delete body.actor;
    if (req.params?.id && !body.id) body.id = req.params.id;
    const actor = packagingActorFromRequest(req);
    const previous = body.id ? await store().get(body.id) : null;
    const result = await store().save(body);
    if (!result.ok) {
      return res.status(400).json({ message: "Packaging definition is invalid", problems: result.problems });
    }
    try {
      assertPackagingVerificationTransitionAllowed({
        admin: actor,
        previousMeasurementStatus: previous?.measurementStatus,
        nextMeasurementStatus: result.packaging.measurementStatus,
      });
    } catch (error) {
      // Roll back the in-memory/file write by restoring previous (or removing new row).
      if (previous) await store().save(previous);
      else await store().remove(result.packaging.id);
      return sendError(res, error);
    }
    return res.status(201).json({
      packaging: result.packaging,
      checkoutEligible: packagingAllowsCheckoutQuote(result.packaging).ok,
      backend: "json",
    });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function removePackagingMaster(req, res) {
  try {
    if (mysqlEnabled(req)) {
      // Hard delete is unsafe with history FKs — require deactivate instead.
      return res.status(405).json({
        message: "MySQL Packaging Master does not support hard delete; deactivate instead",
        code: "PACKAGING_DELETE_UNSUPPORTED",
      });
    }
    const result = await store().remove(req.params.id);
    if (!result.ok) return res.status(404).json({ message: "Packaging definition was not found" });
    return res.json({ removed: true, id: result.id, backend: "json" });
  } catch (error) {
    return sendError(res, error);
  }
}

/* ---------------- MySQL-only operations (flag ON) ---------------- */

export async function submitPackagingMeasurements(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.measure");
    const { write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await write.submitMeasurements({
      packagingId: req.params.id,
      expectedRowVersion: body.expectedRowVersion ?? body.rowVersion,
      measurements: body.measurements || body,
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function verifyPackagingMeasurements(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanVerifyPackaging(packagingActorFromRequest(req), "packaging.verify");
    const { write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await write.verifyMeasurements({
      packagingId: req.params.id,
      expectedRowVersion: body.expectedRowVersion ?? body.rowVersion,
      expectedMeasurementVersion: body.expectedMeasurementVersion ?? body.measurementVersion,
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function revokePackagingVerification(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanVerifyPackaging(packagingActorFromRequest(req), "packaging.unverify");
    const { write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await write.revokeVerification({
      packagingId: req.params.id,
      expectedRowVersion: body.expectedRowVersion ?? body.rowVersion,
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function activatePackagingMaster(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.activate");
    const { write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await write.setPackagingStatus({
      packagingId: req.params.id,
      status: "active",
      expectedRowVersion: body.expectedRowVersion ?? body.rowVersion,
      expectedMeasurementVersion: body.expectedMeasurementVersion ?? body.measurementVersion,
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function deactivatePackagingMaster(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.deactivate");
    const { write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await write.setPackagingStatus({
      packagingId: req.params.id,
      status: "inactive",
      expectedRowVersion: body.expectedRowVersion ?? body.rowVersion,
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function upsertPackagingEligibility(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.eligibility.upsert");
    const { write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await write.upsertEligibility({
      productId: body.productId,
      variantId: body.variantId,
      packagingId: body.packagingId || req.params.id,
      isDefault: body.isDefault !== false,
      status: body.status || "active",
      notes: body.notes || "",
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function deactivatePackagingEligibility(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.eligibility.deactivate");
    const { write } = await mysqlServices(req);
    const result = await write.deactivateEligibility({
      eligibilityId: req.params.eligibilityId,
      actor: packagingActorFromRequest(req),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function listPackagingMeasurementHistory(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    const { write } = await mysqlServices(req);
    const items = await write.listMeasurementHistory(req.params.id, {
      limit: Number(req.query?.limit) || 50,
    });
    return res.json({ items, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function listPackagingAuditLog(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    const { write } = await mysqlServices(req);
    const items = await write.listAuditLog(req.params.id, {
      limit: Number(req.query?.limit) || 50,
    });
    return res.json({ items, appendOnly: true, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function listPackagingEligibility(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.eligibility.list");
    const { reads } = await mysqlServices(req);
    const packagingId = req.params.id;
    const packaging = await reads.getPackagingById(packagingId);
    if (!packaging) {
      return res.status(404).json({
        message: "Packaging definition was not found",
        code: "PACKAGING_NOT_FOUND",
      });
    }
    const items = await reads.listEligibilityForPackaging(packagingId);
    return res.json({
      packagingId: packaging.id,
      items,
      backend: "mysql",
    });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function getPackagingReadinessReport(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanReadPackagingAdmin(packagingActorFromRequest(req), "packaging.readiness");
    const { query } = await mysqlServices(req);
    const report = await loadPackagingReadinessReport(query);
    return res.json({
      ...report,
      backend: "mysql",
      checkoutActivation: false,
      bookingActivation: false,
    });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function exportPackagingMeasurementWorkbook(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanReadPackagingAdmin(packagingActorFromRequest(req), "packaging.measurements.export");
    const { query } = await mysqlServices(req);
    const rows = await buildMeasurementWorkbookRows(query);
    return res.json({
      headers: MEASUREMENT_WORKBOOK_HEADERS,
      rows,
      inventedMeasurements: false,
      backend: "mysql",
    });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function importPackagingMeasurementWorkbook(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.measurements.import");
    const { query } = await mysqlServices(req);
    const result = await applyMeasurementWorkbookImport({
      rows: Array.isArray(req.body?.rows) ? req.body.rows : [],
      confirm: req.body?.confirm === true,
      query,
    });
    return res.json({
      ...result,
      backend: "mysql",
      inventedMeasurements: false,
    });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function bulkAssignPackagingEligibility(req, res) {
  try {
    if (!mysqlEnabled(req)) return mysqlDisabledResponse(res);
    assertCanManagePackaging(packagingActorFromRequest(req), "packaging.eligibility.bulk");
    const { query, write } = await mysqlServices(req);
    const body = req.body || {};
    const result = await applyFitGatedBulkAssignment({
      packagingId: body.packagingId,
      scopes: body.scopes,
      confirm: body.confirm === true,
      actor: packagingActorFromRequest(req),
      query,
      upsertEligibility: (payload) => write.upsertEligibility(payload),
    });
    return res.json({ ...result, backend: "mysql" });
  } catch (error) {
    return sendError(res, error);
  }
}

export function describePackagingAdminCapabilities(req) {
  const actor = packagingActorFromRequest(req);
  return {
    mysqlAdminEnabled: mysqlEnabled(req),
    canManage: canManagePackaging(actor),
    canVerify: canVerifyPackaging(actor),
    canRead: canReadPackagingAdmin(actor),
    selfVerifyAllowed: false,
  };
}
