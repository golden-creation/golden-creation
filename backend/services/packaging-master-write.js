/**
 * MySQL Packaging Master admin write service (Step 351A).
 * Injectable query + withTransaction for source-only tests.
 * Does not open DB connections on import. Does not fall back to JSON store.
 * Admin HTTP routes remain on the local JSON store until a later approved cutover.
 */

import {
  assessPackagingMeasurements,
  createEmptyPackagingDraft,
  packagingAllowsCheckoutQuote,
} from "./packaging-master.js";
import {
  assertCanManagePackaging,
  assertCanVerifyPackaging,
  assertNotSelfVerification,
  isCustomerActor,
} from "./packaging-master-permissions.js";
import {
  createMysqlPackagingRepository,
  mapPackagingRow,
  mapEligibilityRow,
} from "./packaging-master-repository.js";

function cleanId(value) {
  return String(value ?? "").trim().toUpperCase();
}

function cleanText(value) {
  return String(value ?? "").trim();
}

function adminId(actor) {
  const id = Number(actor?.id);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

function adminName(actor) {
  return cleanText(actor?.name || actor?.email || actor?.role || "") || null;
}

function fail(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function jsonOrNull(value) {
  if (value == null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function measurementSnapshot(row) {
  return {
    inner_length: row.innerLength ?? row.inner_length ?? null,
    inner_width: row.innerWidth ?? row.inner_width ?? null,
    inner_height: row.innerHeight ?? row.inner_height ?? null,
    outer_length: row.outerLength ?? row.outer_length ?? null,
    outer_width: row.outerWidth ?? row.outer_width ?? null,
    outer_height: row.outerHeight ?? row.outer_height ?? null,
    empty_weight: row.emptyWeight ?? row.empty_weight ?? null,
    dimension_unit: row.dimensionUnit ?? row.dimension_unit ?? "cm",
    weight_unit: row.weightUnit ?? row.weight_unit ?? "g",
    measurement_status: row.measurementStatus ?? row.measurement_status ?? null,
    measurement_version: row.measurementVersion ?? row.measurement_version ?? null,
    status: row.status ?? null,
    row_version: row.rowVersion ?? row.row_version ?? null,
  };
}

function measurementFieldMissing(packaging = {}) {
  return [
    packaging.innerLength ?? packaging.inner_length,
    packaging.innerWidth ?? packaging.inner_width,
    packaging.innerHeight ?? packaging.inner_height,
    packaging.outerLength ?? packaging.outer_length,
    packaging.outerWidth ?? packaging.outer_width,
    packaging.outerHeight ?? packaging.outer_height,
    packaging.emptyWeight ?? packaging.empty_weight,
  ].some((value) => value == null || value === "");
}

/**
 * Activation requires independently verified measurements for the current
 * measurement version. Verification is current only when status is verified,
 * verified_by/verified_at are present, and measurements are complete and valid.
 */
export function assessPackagingActivationReadiness(packaging = {}, { expectedMeasurementVersion } = {}) {
  if (measurementFieldMissing(packaging)) {
    return {
      ok: false,
      code: "PACKAGING_MEASUREMENT_INCOMPLETE",
      message: "Activation requires complete stored measurements",
    };
  }

  const assessment = assessPackagingMeasurements(packaging);
  if (!assessment.complete) {
    return {
      ok: false,
      code: "PACKAGING_MEASUREMENT_INVALID",
      message: "Activation requires valid stored measurements",
      errors: assessment.errors,
    };
  }

  const measurementStatus = String(packaging.measurementStatus || packaging.measurement_status || "")
    .trim()
    .toLowerCase();
  if (measurementStatus !== "verified") {
    return {
      ok: false,
      code: "PACKAGING_NOT_VERIFIED",
      message: "Activation requires independently verified measurements",
    };
  }

  const verifiedBy = packaging.verifiedBy ?? packaging.verified_by;
  const verifiedAt = packaging.verifiedAt ?? packaging.verified_at;
  if (verifiedBy == null || verifiedBy === "" || !verifiedAt) {
    return {
      ok: false,
      code: "PACKAGING_VERIFICATION_STALE",
      message: "Verification is missing for the current measurement version",
    };
  }

  if (
    expectedMeasurementVersion != null &&
    expectedMeasurementVersion !== "" &&
    Number(expectedMeasurementVersion) !== Number(packaging.measurementVersion ?? packaging.measurement_version)
  ) {
    return {
      ok: false,
      code: "PACKAGING_VERSION_CONFLICT",
      message: "measurement_version conflict",
      expectedMeasurementVersion: Number(expectedMeasurementVersion),
      actualMeasurementVersion: packaging.measurementVersion ?? packaging.measurement_version,
    };
  }

  return { ok: true, code: "", message: "" };
}

function measurementsEqual(a, b) {
  const keys = [
    "innerLength",
    "innerWidth",
    "innerHeight",
    "outerLength",
    "outerWidth",
    "outerHeight",
    "emptyWeight",
    "dimensionUnit",
    "weightUnit",
  ];
  return keys.every((key) => String(a?.[key] ?? "") === String(b?.[key] ?? ""));
}

/**
 * Measurement history is unique on (packaging_id, measurement_version).
 * Only append a history row when the version is new (created / measured /
 * revoked). Same-version events (verify, status_changed) are audit-only so we
 * never rewrite immutable history or collide with uq_packaging_measurement_version.
 */
function shouldAppendMeasurementHistory(action, previous, next) {
  // Same-version lifecycle events are recorded in packaging_audit_log only.
  if (action === "verified" || action === "status_changed") return false;
  if (action === "created") return true;
  if (!previous) return true;
  return Number(next?.measurementVersion) !== Number(previous?.measurementVersion);
}

async function insertHistory(txQuery, { packagingId, previous, next, action, actor }) {
  if (!shouldAppendMeasurementHistory(action, previous, next)) {
    return { skipped: true, reason: "same_measurement_version" };
  }
  await txQuery(
    `INSERT INTO packaging_measurement_history
      (packaging_id, measurement_version, previous_measurement_version, action,
       inner_length, inner_width, inner_height,
       outer_length, outer_width, outer_height, empty_weight,
       dimension_unit, weight_unit, measurement_status,
       previous_inner_length, previous_inner_width, previous_inner_height,
       previous_outer_length, previous_outer_width, previous_outer_height,
       previous_empty_weight, previous_dimension_unit, previous_weight_unit,
       previous_measurement_status, actor_admin_id, actor_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      packagingId,
      next.measurementVersion,
      previous?.measurementVersion ?? null,
      action,
      next.innerLength,
      next.innerWidth,
      next.innerHeight,
      next.outerLength,
      next.outerWidth,
      next.outerHeight,
      next.emptyWeight,
      next.dimensionUnit,
      next.weightUnit,
      next.measurementStatus,
      previous?.innerLength ?? null,
      previous?.innerWidth ?? null,
      previous?.innerHeight ?? null,
      previous?.outerLength ?? null,
      previous?.outerWidth ?? null,
      previous?.outerHeight ?? null,
      previous?.emptyWeight ?? null,
      previous?.dimensionUnit ?? null,
      previous?.weightUnit ?? null,
      previous?.measurementStatus ?? null,
      adminId(actor),
      adminName(actor),
    ]
  );
  return { skipped: false };
}

async function insertAudit(txQuery, { actionName, entityType, entityId, packagingId, before, after, detail, actor }) {
  try {
    await txQuery(
      `INSERT INTO packaging_audit_log
        (actor_admin_id, actor_name, actor_email, actor_role, action_name,
         entity_type, entity_id, packaging_id, before_summary, after_summary, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        adminId(actor),
        adminName(actor),
        cleanText(actor?.email) || null,
        cleanText(actor?.role) || null,
        actionName,
        entityType,
        String(entityId),
        packagingId ? cleanId(packagingId) : null,
        jsonOrNull(before),
        jsonOrNull(after),
        jsonOrNull(detail),
      ]
    );
  } catch (error) {
    throw fail("PACKAGING_AUDIT_WRITE_FAILED", "Packaging audit write failed", { cause: error });
  }
}

async function loadPackagingForUpdate(txQuery, id) {
  const rows = await txQuery(
    `SELECT id, name, inner_length, inner_width, inner_height,
            outer_length, outer_width, outer_height, empty_weight,
            dimension_unit, weight_unit, status, measurement_status,
            measurement_version, row_version, notes,
            created_by, updated_by, verified_by, verified_at, created_at, updated_at
       FROM packaging_master
      WHERE id = ?
      LIMIT 1
      FOR UPDATE`,
    [cleanId(id)]
  );
  return mapPackagingRow(Array.isArray(rows) ? rows[0] : null);
}

async function assertRowVersion(current, expectedRowVersion) {
  if (expectedRowVersion == null) {
    throw fail("PACKAGING_ROW_VERSION_REQUIRED", "expectedRowVersion is required");
  }
  if (Number(current.rowVersion) !== Number(expectedRowVersion)) {
    throw fail("PACKAGING_ROW_VERSION_CONFLICT", "Packaging row_version conflict", {
      expectedRowVersion: Number(expectedRowVersion),
      actualRowVersion: current.rowVersion,
      measurementVersion: current.measurementVersion,
    });
  }
}

/**
 * @param {{
 *   query: Function,
 *   withTransaction: (work: (tx: { query: Function }) => Promise<any>) => Promise<any>,
 *   env?: object,
 *   policy?: { allowSelfVerify?: boolean },
 * }} deps
 */
export function createPackagingMasterWriteService({
  query,
  withTransaction,
  env = process.env,
  policy = {},
} = {}) {
  if (typeof query !== "function") {
    throw new Error("packaging write service requires an injectable query function");
  }
  if (typeof withTransaction !== "function") {
    throw new Error("packaging write service requires an injectable withTransaction function");
  }

  const reads = createMysqlPackagingRepository({ query });

  async function runWrite(work) {
    try {
      return await withTransaction(async (tx) => {
        if (!tx || typeof tx.query !== "function") {
          throw fail("PACKAGING_TX_INVALID", "Transaction query is required");
        }
        return work(tx.query);
      });
    } catch (error) {
      if (error?.code) throw error;
      throw fail("PACKAGING_WRITE_FAILED", error?.message || "Packaging write failed", {
        cause: error,
      });
    }
  }

  function denyCustomer(actor, action) {
    if (isCustomerActor(actor)) {
      throw fail("PACKAGING_CUSTOMER_WRITE_DENIED", "Customers cannot write Packaging Master records", {
        action,
      });
    }
  }

  return {
    /** Read helpers expose the same injectable query (no JSON fallback). */
    reads,

    async createDraft({ packaging = {}, actor } = {}) {
      denyCustomer(actor, "packaging.create");
      assertCanManagePackaging(actor, "packaging.create");

      const draft = createEmptyPackagingDraft({
        ...packaging,
        status: packaging.status || "inactive",
        measurementStatus: "incomplete",
        measurementVersion: 1,
      });
      const id = cleanId(draft.id);
      const name = cleanText(draft.name);
      if (!id || !/^[A-Z0-9][A-Z0-9_-]{1,40}$/.test(id)) {
        throw fail("PACKAGING_ID_INVALID", "packaging id is invalid");
      }
      if (!name) throw fail("PACKAGING_NAME_REQUIRED", "packaging name is required");

      const assessment = assessPackagingMeasurements(draft);
      const measurementStatus = assessment.complete ? "unverified" : "incomplete";

      return runWrite(async (txQuery) => {
        const existing = await loadPackagingForUpdate(txQuery, id);
        if (existing) throw fail("PACKAGING_ALREADY_EXISTS", `Packaging ${id} already exists`);

        await txQuery(
          `INSERT INTO packaging_master
            (id, name, inner_length, inner_width, inner_height,
             outer_length, outer_width, outer_height, empty_weight,
             dimension_unit, weight_unit, status, measurement_status,
             measurement_version, row_version, notes, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inactive', ?, 1, 1, ?, ?, ?)`,
          [
            id,
            name,
            draft.innerLength,
            draft.innerWidth,
            draft.innerHeight,
            draft.outerLength,
            draft.outerWidth,
            draft.outerHeight,
            draft.emptyWeight,
            draft.dimensionUnit || "cm",
            draft.weightUnit || "g",
            measurementStatus,
            cleanText(draft.notes),
            adminId(actor),
            adminId(actor),
          ]
        );

        const created = await loadPackagingForUpdate(txQuery, id);
        await insertHistory(txQuery, {
          packagingId: id,
          previous: null,
          next: created,
          action: "created",
          actor,
        });
        await insertAudit(txQuery, {
          actionName: "packaging.create",
          entityType: "packaging_master",
          entityId: id,
          packagingId: id,
          before: null,
          after: measurementSnapshot(created),
          detail: { checkoutEligible: packagingAllowsCheckoutQuote(created).ok },
          actor,
        });

        return {
          ok: true,
          packaging: created,
          invalidatesQuotes: false,
          checkoutEligible: packagingAllowsCheckoutQuote(created).ok,
        };
      });
    },

    async updateUnverifiedPackaging({
      packagingId,
      expectedRowVersion,
      patch = {},
      actor,
    } = {}) {
      denyCustomer(actor, "packaging.update");
      assertCanManagePackaging(actor, "packaging.update");
      const id = cleanId(packagingId);

      return runWrite(async (txQuery) => {
        const current = await loadPackagingForUpdate(txQuery, id);
        if (!current) throw fail("PACKAGING_NOT_FOUND", "Packaging not found");
        await assertRowVersion(current, expectedRowVersion);

        if (current.measurementStatus === "verified") {
          throw fail(
            "PACKAGING_VERIFIED_LOCKED",
            "Verified packaging cannot be edited; submit new measurements or revoke verification first"
          );
        }

        const next = {
          ...current,
          name: patch.name != null ? cleanText(patch.name) : current.name,
          notes: patch.notes != null ? cleanText(patch.notes) : current.notes,
          innerLength: patch.innerLength !== undefined ? patch.innerLength : current.innerLength,
          innerWidth: patch.innerWidth !== undefined ? patch.innerWidth : current.innerWidth,
          innerHeight: patch.innerHeight !== undefined ? patch.innerHeight : current.innerHeight,
          outerLength: patch.outerLength !== undefined ? patch.outerLength : current.outerLength,
          outerWidth: patch.outerWidth !== undefined ? patch.outerWidth : current.outerWidth,
          outerHeight: patch.outerHeight !== undefined ? patch.outerHeight : current.outerHeight,
          emptyWeight: patch.emptyWeight !== undefined ? patch.emptyWeight : current.emptyWeight,
          dimensionUnit:
            patch.dimensionUnit != null ? cleanText(patch.dimensionUnit) || "cm" : current.dimensionUnit,
          weightUnit: patch.weightUnit != null ? cleanText(patch.weightUnit) || "g" : current.weightUnit,
        };
        if (!next.name) throw fail("PACKAGING_NAME_REQUIRED", "packaging name is required");

        const measurementChanged = !measurementsEqual(current, next);
        const assessment = assessPackagingMeasurements(next);
        let measurementStatus = assessment.complete ? "unverified" : "incomplete";
        let measurementVersion = current.measurementVersion;
        if (measurementChanged) {
          measurementVersion += 1;
          measurementStatus = assessment.complete ? "unverified" : "incomplete";
        }

        const result = await txQuery(
          `UPDATE packaging_master
              SET name = ?, notes = ?,
                  inner_length = ?, inner_width = ?, inner_height = ?,
                  outer_length = ?, outer_width = ?, outer_height = ?, empty_weight = ?,
                  dimension_unit = ?, weight_unit = ?,
                  measurement_status = ?, measurement_version = ?,
                  row_version = row_version + 1,
                  updated_by = ?,
                  verified_by = NULL,
                  verified_at = NULL
            WHERE id = ? AND row_version = ?`,
          [
            next.name,
            next.notes,
            next.innerLength,
            next.innerWidth,
            next.innerHeight,
            next.outerLength,
            next.outerWidth,
            next.outerHeight,
            next.emptyWeight,
            next.dimensionUnit,
            next.weightUnit,
            measurementStatus,
            measurementVersion,
            adminId(actor),
            id,
            Number(expectedRowVersion),
          ]
        );
        if (!result || Number(result.affectedRows || 0) !== 1) {
          throw fail("PACKAGING_ROW_VERSION_CONFLICT", "Packaging row_version conflict");
        }

        const updated = await loadPackagingForUpdate(txQuery, id);
        if (measurementChanged) {
          await insertHistory(txQuery, {
            packagingId: id,
            previous: current,
            next: updated,
            action: "measured",
            actor,
          });
        }
        await insertAudit(txQuery, {
          actionName: "packaging.update",
          entityType: "packaging_master",
          entityId: id,
          packagingId: id,
          before: measurementSnapshot(current),
          after: measurementSnapshot(updated),
          detail: { measurementChanged, invalidatesQuotes: measurementChanged },
          actor,
        });

        return {
          ok: true,
          packaging: updated,
          invalidatesQuotes: measurementChanged,
          checkoutEligible: packagingAllowsCheckoutQuote(updated).ok,
        };
      });
    },

    async setPackagingStatus({
      packagingId,
      status,
      expectedRowVersion,
      expectedMeasurementVersion,
      actor,
    } = {}) {
      denyCustomer(actor, "packaging.deactivate");
      assertCanManagePackaging(actor, status === "active" ? "packaging.activate" : "packaging.deactivate");
      const nextStatus = cleanText(status).toLowerCase();
      if (nextStatus !== "active" && nextStatus !== "inactive") {
        throw fail("PACKAGING_STATUS_INVALID", "status must be active or inactive");
      }
      const id = cleanId(packagingId);

      return runWrite(async (txQuery) => {
        const current = await loadPackagingForUpdate(txQuery, id);
        if (!current) throw fail("PACKAGING_NOT_FOUND", "Packaging not found");

        if (nextStatus === "active") {
          const readiness = assessPackagingActivationReadiness(current, { expectedMeasurementVersion });
          if (current.status === "active" && readiness.ok) {
            return {
              ok: true,
              packaging: current,
              idempotent: true,
              invalidatesQuotes: false,
              checkoutEligible: packagingAllowsCheckoutQuote(current).ok,
            };
          }
          await assertRowVersion(current, expectedRowVersion);
          if (!readiness.ok) {
            throw fail(readiness.code, readiness.message, {
              errors: readiness.errors,
              expectedMeasurementVersion: readiness.expectedMeasurementVersion,
              actualMeasurementVersion: readiness.actualMeasurementVersion,
            });
          }
        } else if (cleanText(current.status).toLowerCase() === "inactive") {
          return {
            ok: true,
            packaging: current,
            idempotent: true,
            invalidatesQuotes: false,
            checkoutEligible: packagingAllowsCheckoutQuote(current).ok,
          };
        } else {
          await assertRowVersion(current, expectedRowVersion);
        }

        const result = await txQuery(
          `UPDATE packaging_master
              SET status = ?, row_version = row_version + 1, updated_by = ?
            WHERE id = ? AND row_version = ?`,
          [nextStatus, adminId(actor), id, Number(expectedRowVersion)]
        );
        if (!result || Number(result.affectedRows || 0) !== 1) {
          throw fail("PACKAGING_ROW_VERSION_CONFLICT", "Packaging row_version conflict");
        }

        const updated = await loadPackagingForUpdate(txQuery, id);
        await insertHistory(txQuery, {
          packagingId: id,
          previous: current,
          next: updated,
          action: "status_changed",
          actor,
        });
        await insertAudit(txQuery, {
          actionName: nextStatus === "active" ? "packaging.activate" : "packaging.deactivate",
          entityType: "packaging_master",
          entityId: id,
          packagingId: id,
          before: measurementSnapshot(current),
          after: measurementSnapshot(updated),
          detail: {
            invalidatesQuotes: nextStatus === "inactive" || !packagingAllowsCheckoutQuote(updated).ok,
          },
          actor,
        });

        return {
          ok: true,
          packaging: updated,
          invalidatesQuotes: true,
          checkoutEligible: packagingAllowsCheckoutQuote(updated).ok,
        };
      });
    },

    async submitMeasurements({ packagingId, measurements = {}, expectedRowVersion, actor } = {}) {
      denyCustomer(actor, "packaging.measure");
      assertCanManagePackaging(actor, "packaging.measure");
      const id = cleanId(packagingId);

      return runWrite(async (txQuery) => {
        const current = await loadPackagingForUpdate(txQuery, id);
        if (!current) throw fail("PACKAGING_NOT_FOUND", "Packaging not found");
        await assertRowVersion(current, expectedRowVersion);

        const next = {
          ...current,
          innerLength: measurements.innerLength,
          innerWidth: measurements.innerWidth,
          innerHeight: measurements.innerHeight,
          outerLength: measurements.outerLength,
          outerWidth: measurements.outerWidth,
          outerHeight: measurements.outerHeight,
          emptyWeight: measurements.emptyWeight,
          dimensionUnit: cleanText(measurements.dimensionUnit || current.dimensionUnit || "cm") || "cm",
          weightUnit: cleanText(measurements.weightUnit || current.weightUnit || "g") || "g",
        };
        const assessment = assessPackagingMeasurements(next);
        if (!assessment.complete) {
          throw fail("PACKAGING_MEASUREMENT_INCOMPLETE", "Measurements are incomplete", {
            errors: assessment.errors,
          });
        }

        const measurementVersion = current.measurementVersion + 1;
        const result = await txQuery(
          `UPDATE packaging_master
              SET inner_length = ?, inner_width = ?, inner_height = ?,
                  outer_length = ?, outer_width = ?, outer_height = ?, empty_weight = ?,
                  dimension_unit = ?, weight_unit = ?,
                  measurement_status = 'unverified',
                  measurement_version = ?,
                  row_version = row_version + 1,
                  updated_by = ?,
                  verified_by = NULL,
                  verified_at = NULL
            WHERE id = ? AND row_version = ?`,
          [
            next.innerLength,
            next.innerWidth,
            next.innerHeight,
            next.outerLength,
            next.outerWidth,
            next.outerHeight,
            next.emptyWeight,
            next.dimensionUnit,
            next.weightUnit,
            measurementVersion,
            adminId(actor),
            id,
            Number(expectedRowVersion),
          ]
        );
        if (!result || Number(result.affectedRows || 0) !== 1) {
          throw fail("PACKAGING_ROW_VERSION_CONFLICT", "Packaging row_version conflict");
        }

        const updated = await loadPackagingForUpdate(txQuery, id);
        await insertHistory(txQuery, {
          packagingId: id,
          previous: current,
          next: updated,
          action: current.measurementStatus === "verified" ? "unverified" : "measured",
          actor,
        });
        await insertAudit(txQuery, {
          actionName: "packaging.measure",
          entityType: "packaging_master",
          entityId: id,
          packagingId: id,
          before: measurementSnapshot(current),
          after: measurementSnapshot(updated),
          detail: { invalidatesQuotes: true },
          actor,
        });

        return {
          ok: true,
          packaging: updated,
          invalidatesQuotes: true,
          checkoutEligible: false,
        };
      });
    },

    async verifyMeasurements({
      packagingId,
      expectedRowVersion,
      expectedMeasurementVersion,
      actor,
    } = {}) {
      denyCustomer(actor, "packaging.verify");
      const id = cleanId(packagingId);

      return runWrite(async (txQuery) => {
        const current = await loadPackagingForUpdate(txQuery, id);
        if (!current) throw fail("PACKAGING_NOT_FOUND", "Packaging not found");
        await assertRowVersion(current, expectedRowVersion);

        assertNotSelfVerification({
          admin: actor,
          measuredByAdminId: current.updatedBy,
          updatedByAdminId: current.updatedBy,
          env,
          policy,
        });

        if (
          expectedMeasurementVersion != null &&
          Number(expectedMeasurementVersion) !== Number(current.measurementVersion)
        ) {
          throw fail("PACKAGING_VERSION_CONFLICT", "measurement_version conflict", {
            expectedMeasurementVersion: Number(expectedMeasurementVersion),
            actualMeasurementVersion: current.measurementVersion,
          });
        }

        const gate = assessPackagingMeasurements(current);
        if (!gate.complete) {
          throw fail("PACKAGING_MEASUREMENT_INCOMPLETE", "Cannot verify incomplete measurements", {
            errors: gate.errors,
          });
        }
        if (current.measurementStatus === "verified") {
          throw fail("PACKAGING_ALREADY_VERIFIED", "Packaging is already verified");
        }

        const result = await txQuery(
          `UPDATE packaging_master
              SET measurement_status = 'verified',
                  verified_by = ?,
                  verified_at = NOW(),
                  row_version = row_version + 1,
                  updated_by = ?
            WHERE id = ? AND row_version = ? AND measurement_version = ?`,
          [
            adminId(actor),
            adminId(actor),
            id,
            Number(expectedRowVersion),
            Number(current.measurementVersion),
          ]
        );
        if (!result || Number(result.affectedRows || 0) !== 1) {
          throw fail("PACKAGING_ROW_VERSION_CONFLICT", "Packaging row_version conflict");
        }

        const updated = await loadPackagingForUpdate(txQuery, id);
        await insertHistory(txQuery, {
          packagingId: id,
          previous: current,
          next: updated,
          action: "verified",
          actor,
        });
        await insertAudit(txQuery, {
          actionName: "packaging.verify",
          entityType: "packaging_master",
          entityId: id,
          packagingId: id,
          before: measurementSnapshot(current),
          after: measurementSnapshot(updated),
          detail: { invalidatesQuotes: false },
          actor,
        });

        return {
          ok: true,
          packaging: updated,
          invalidatesQuotes: false,
          checkoutEligible: packagingAllowsCheckoutQuote(updated).ok,
        };
      });
    },

    async revokeVerification({ packagingId, expectedRowVersion, actor } = {}) {
      denyCustomer(actor, "packaging.unverify");
      assertCanVerifyPackaging(actor, "packaging.unverify");
      const id = cleanId(packagingId);

      return runWrite(async (txQuery) => {
        const current = await loadPackagingForUpdate(txQuery, id);
        if (!current) throw fail("PACKAGING_NOT_FOUND", "Packaging not found");
        await assertRowVersion(current, expectedRowVersion);
        if (current.measurementStatus !== "verified") {
          throw fail("PACKAGING_NOT_VERIFIED", "Packaging is not verified");
        }

        const measurementVersion = current.measurementVersion + 1;
        const result = await txQuery(
          `UPDATE packaging_master
              SET measurement_status = 'unverified',
                  measurement_version = ?,
                  verified_by = NULL,
                  verified_at = NULL,
                  row_version = row_version + 1,
                  updated_by = ?
            WHERE id = ? AND row_version = ?`,
          [measurementVersion, adminId(actor), id, Number(expectedRowVersion)]
        );
        if (!result || Number(result.affectedRows || 0) !== 1) {
          throw fail("PACKAGING_ROW_VERSION_CONFLICT", "Packaging row_version conflict");
        }

        const updated = await loadPackagingForUpdate(txQuery, id);
        await insertHistory(txQuery, {
          packagingId: id,
          previous: current,
          next: updated,
          action: "unverified",
          actor,
        });
        await insertAudit(txQuery, {
          actionName: "packaging.unverify",
          entityType: "packaging_master",
          entityId: id,
          packagingId: id,
          before: measurementSnapshot(current),
          after: measurementSnapshot(updated),
          detail: { invalidatesQuotes: true },
          actor,
        });

        return {
          ok: true,
          packaging: updated,
          invalidatesQuotes: true,
          checkoutEligible: false,
        };
      });
    },

    async upsertEligibility({
      productId,
      variantId = null,
      packagingId,
      isDefault = true,
      status = "active",
      notes = "",
      actor,
    } = {}) {
      denyCustomer(actor, "packaging.eligibility.upsert");
      assertCanManagePackaging(actor, "packaging.eligibility.upsert");

      const pid = Number(productId);
      const pkg = cleanId(packagingId);
      const nextStatus = cleanText(status).toLowerCase() === "active" ? "active" : "inactive";
      const vid =
        variantId == null || variantId === "" || Number(variantId) === 0
          ? null
          : Number(variantId);

      if (!Number.isSafeInteger(pid) || pid < 1) {
        throw fail("PACKAGING_PRODUCT_ID_INVALID", "productId is invalid");
      }
      if (!pkg) throw fail("PACKAGING_ID_INVALID", "packagingId is invalid");
      if (vid != null && (!Number.isSafeInteger(vid) || vid < 1)) {
        throw fail("PACKAGING_VARIANT_ID_INVALID", "variantId is invalid");
      }

      return runWrite(async (txQuery) => {
        const packagingRows = await txQuery(
          `SELECT id, status, measurement_status FROM packaging_master WHERE id = ? LIMIT 1`,
          [pkg]
        );
        const packaging = Array.isArray(packagingRows) ? packagingRows[0] : null;
        if (!packaging) throw fail("PACKAGING_NOT_FOUND", "Packaging not found");

        const productRows = await txQuery(`SELECT id FROM products WHERE id = ? LIMIT 1`, [pid]);
        if (!Array.isArray(productRows) || !productRows[0]) {
          throw fail("PACKAGING_PRODUCT_NOT_FOUND", "Product not found");
        }

        if (vid != null) {
          const variantRows = await txQuery(
            `SELECT id, product_id FROM product_variants WHERE id = ? LIMIT 1`,
            [vid]
          );
          const variant = Array.isArray(variantRows) ? variantRows[0] : null;
          if (!variant) throw fail("PACKAGING_VARIANT_NOT_FOUND", "Variant not found");
          if (Number(variant.product_id) !== pid) {
            throw fail(
              "PACKAGING_VARIANT_PRODUCT_MISMATCH",
              "Variant does not belong to the given product"
            );
          }
        }

        const existingRows = await txQuery(
          `SELECT id, product_id, variant_id, packaging_id, is_default, status, approved_by, approved_at, notes
             FROM packaging_sku_eligibility
            WHERE product_id = ?
              AND packaging_id = ?
              AND variant_key = ?
            LIMIT 1
            FOR UPDATE`,
          [pid, pkg, vid == null ? 0 : vid]
        );
        const existing = mapEligibilityRow(Array.isArray(existingRows) ? existingRows[0] : null);

        let eligibility;
        if (existing) {
          await txQuery(
            `UPDATE packaging_sku_eligibility
                SET is_default = ?, status = ?, notes = ?,
                    approved_by = ?, approved_at = CASE WHEN ? = 'active' THEN NOW() ELSE approved_at END,
                    updated_by = ?
              WHERE id = ?`,
            [
              isDefault ? 1 : 0,
              nextStatus,
              cleanText(notes),
              nextStatus === "active" ? adminId(actor) : existing.approvedBy,
              nextStatus,
              adminId(actor),
              existing.id,
            ]
          );
          const refreshed = await txQuery(
            `SELECT id, product_id, variant_id, packaging_id, is_default, status, approved_by, approved_at, notes
               FROM packaging_sku_eligibility WHERE id = ?`,
            [existing.id]
          );
          eligibility = mapEligibilityRow(refreshed[0]);
        } else {
          const insertResult = await txQuery(
            `INSERT INTO packaging_sku_eligibility
              (product_id, variant_id, packaging_id, is_default, status, approved_by, approved_at, notes, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? = 'active' THEN NOW() ELSE NULL END, ?, ?, ?)`,
            [
              pid,
              vid,
              pkg,
              isDefault ? 1 : 0,
              nextStatus,
              nextStatus === "active" ? adminId(actor) : null,
              nextStatus,
              cleanText(notes),
              adminId(actor),
              adminId(actor),
            ]
          );
          const newId = insertResult?.insertId;
          const refreshed = await txQuery(
            `SELECT id, product_id, variant_id, packaging_id, is_default, status, approved_by, approved_at, notes
               FROM packaging_sku_eligibility WHERE id = ?`,
            [newId]
          );
          eligibility = mapEligibilityRow(refreshed[0]);
        }

        await insertAudit(txQuery, {
          actionName: "packaging.eligibility.upsert",
          entityType: "packaging_sku_eligibility",
          entityId: String(eligibility.id),
          packagingId: pkg,
          before: existing,
          after: eligibility,
          detail: {
            productId: pid,
            variantId: vid,
            invalidatesQuotes: true,
            checkoutUsesPackaging:
              packaging.status === "active" && packaging.measurement_status === "verified",
          },
          actor,
        });

        return {
          ok: true,
          eligibility,
          invalidatesQuotes: true,
        };
      });
    },

    async deactivateEligibility({ eligibilityId, actor } = {}) {
      denyCustomer(actor, "packaging.eligibility.deactivate");
      assertCanManagePackaging(actor, "packaging.eligibility.deactivate");
      const eid = Number(eligibilityId);
      if (!Number.isSafeInteger(eid) || eid < 1) {
        throw fail("PACKAGING_ELIGIBILITY_ID_INVALID", "eligibilityId is invalid");
      }

      return runWrite(async (txQuery) => {
        const rows = await txQuery(
          `SELECT id, product_id, variant_id, packaging_id, is_default, status, approved_by, approved_at, notes
             FROM packaging_sku_eligibility WHERE id = ? LIMIT 1 FOR UPDATE`,
          [eid]
        );
        const existing = mapEligibilityRow(Array.isArray(rows) ? rows[0] : null);
        if (!existing) throw fail("PACKAGING_ELIGIBILITY_NOT_FOUND", "Eligibility not found");

        await txQuery(
          `UPDATE packaging_sku_eligibility
              SET status = 'inactive', is_default = 0, updated_by = ?
            WHERE id = ?`,
          [adminId(actor), eid]
        );
        const refreshed = await txQuery(
          `SELECT id, product_id, variant_id, packaging_id, is_default, status, approved_by, approved_at, notes
             FROM packaging_sku_eligibility WHERE id = ?`,
          [eid]
        );
        const eligibility = mapEligibilityRow(refreshed[0]);

        await insertAudit(txQuery, {
          actionName: "packaging.eligibility.deactivate",
          entityType: "packaging_sku_eligibility",
          entityId: String(eid),
          packagingId: eligibility.packagingId,
          before: existing,
          after: eligibility,
          detail: { invalidatesQuotes: true },
          actor,
        });

        return { ok: true, eligibility, invalidatesQuotes: true };
      });
    },

    listMeasurementHistory(packagingId, options) {
      return reads.listMeasurementHistory(packagingId, options);
    },

    listAuditLog(packagingId, options) {
      return reads.listAuditLog(packagingId, options);
    },
  };
}
