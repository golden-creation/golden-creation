/**
 * Read-only MySQL/MariaDB Packaging Master repository (Step 350A).
 * Injectable query function for tests — does not open connections on import.
 * Local JSON store is NOT used as a production fallback.
 */

function cleanId(value) {
  return String(value ?? "").trim().toUpperCase();
}

function num(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function mapPackagingRow(row) {
  if (!row) return null;
  return {
    id: cleanId(row.id),
    name: String(row.name || "").trim(),
    innerLength: num(row.inner_length),
    innerWidth: num(row.inner_width),
    innerHeight: num(row.inner_height),
    outerLength: num(row.outer_length),
    outerWidth: num(row.outer_width),
    outerHeight: num(row.outer_height),
    emptyWeight: num(row.empty_weight),
    dimensionUnit: String(row.dimension_unit || "cm").trim() || "cm",
    weightUnit: String(row.weight_unit || "g").trim() || "g",
    status: String(row.status || "").trim().toLowerCase(),
    measurementStatus: String(row.measurement_status || "").trim().toLowerCase(),
    measurementVersion: num(row.measurement_version) || 1,
    rowVersion: num(row.row_version) || 1,
    notes: String(row.notes || ""),
    createdBy: num(row.created_by),
    updatedBy: num(row.updated_by),
    verifiedBy: num(row.verified_by),
    verifiedAt: row.verified_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

export function mapEligibilityRow(row) {
  if (!row) return null;
  return {
    id: num(row.id),
    productId: num(row.product_id),
    variantId: row.variant_id == null || row.variant_id === "" ? null : num(row.variant_id),
    packagingId: cleanId(row.packaging_id),
    isDefault: Boolean(Number(row.is_default)),
    status: String(row.status || "").trim().toLowerCase(),
    approvedBy: num(row.approved_by),
    approvedAt: row.approved_at || null,
    notes: String(row.notes || ""),
  };
}

export function mapHistoryRow(row) {
  if (!row) return null;
  return {
    id: num(row.id),
    packagingId: cleanId(row.packaging_id),
    measurementVersion: num(row.measurement_version),
    previousMeasurementVersion: num(row.previous_measurement_version),
    action: String(row.action || ""),
    measurementStatus: String(row.measurement_status || "").trim().toLowerCase(),
    actorAdminId: num(row.actor_admin_id),
    actorName: String(row.actor_name || ""),
    createdAt: row.created_at || null,
  };
}

export function mapAuditRow(row) {
  if (!row) return null;
  return {
    id: num(row.id),
    createdAt: row.created_at || null,
    actorAdminId: num(row.actor_admin_id),
    actionName: String(row.action_name || ""),
    entityType: String(row.entity_type || ""),
    entityId: String(row.entity_id || ""),
    packagingId: row.packaging_id ? cleanId(row.packaging_id) : null,
    beforeSummary: row.before_summary ?? null,
    afterSummary: row.after_summary ?? null,
  };
}

/**
 * @param {{ query: (sql: string, params?: any[]) => Promise<any> }} deps
 */
export function createMysqlPackagingRepository({ query } = {}) {
  if (typeof query !== "function") {
    throw new Error("packaging repository requires an injectable query function");
  }

  async function safeQuery(sql, params = []) {
    try {
      return await query(sql, params);
    } catch (error) {
      const wrapped = new Error("Packaging Master repository unavailable");
      wrapped.code = "PACKAGING_REPOSITORY_UNAVAILABLE";
      wrapped.cause = error;
      throw wrapped;
    }
  }

  return {
    async getPackagingById(id) {
      const key = cleanId(id);
      if (!key) return null;
      const rows = await safeQuery(
        `SELECT id, name, inner_length, inner_width, inner_height,
                outer_length, outer_width, outer_height, empty_weight,
                dimension_unit, weight_unit, status, measurement_status,
                measurement_version, row_version, notes,
                created_by, updated_by, verified_by, verified_at, created_at, updated_at
           FROM packaging_master
          WHERE id = ?
          LIMIT 1`,
        [key]
      );
      return mapPackagingRow(Array.isArray(rows) ? rows[0] : null);
    },

    async listActiveVerifiedPackaging() {
      const rows = await safeQuery(
        `SELECT id, name, inner_length, inner_width, inner_height,
                outer_length, outer_width, outer_height, empty_weight,
                dimension_unit, weight_unit, status, measurement_status,
                measurement_version, row_version, notes,
                created_by, updated_by, verified_by, verified_at, created_at, updated_at
           FROM packaging_master
          WHERE status = 'active' AND measurement_status = 'verified'
          ORDER BY id ASC`
      );
      return (Array.isArray(rows) ? rows : []).map(mapPackagingRow);
    },

    /** Admin list — all statuses. Checkout eligibility still requires active+verified. */
    async listAllPackaging() {
      const rows = await safeQuery(
        `SELECT id, name, inner_length, inner_width, inner_height,
                outer_length, outer_width, outer_height, empty_weight,
                dimension_unit, weight_unit, status, measurement_status,
                measurement_version, row_version, notes,
                created_by, updated_by, verified_by, verified_at, created_at, updated_at
           FROM packaging_master
          ORDER BY id ASC`
      );
      return (Array.isArray(rows) ? rows : []).map(mapPackagingRow);
    },

    async getMeasurementVersion(id) {
      const packaging = await this.getPackagingById(id);
      return packaging ? packaging.measurementVersion : null;
    },

    /**
     * Active eligibility rows for a product/variant scope.
     * Variant-specific rows are returned when variantId is set; callers decide precedence.
     */
    async listEligibilityForSku(productId, variantId = null) {
      const pid = Number(productId);
      if (!Number.isSafeInteger(pid) || pid < 1) return [];
      const vid =
        variantId == null || variantId === "" || Number(variantId) === 0
          ? null
          : Number(variantId);

      if (vid != null && Number.isSafeInteger(vid)) {
        const rows = await safeQuery(
          `SELECT id, product_id, variant_id, packaging_id, is_default, status,
                  approved_by, approved_at, notes
             FROM packaging_sku_eligibility
            WHERE product_id = ?
              AND status = 'active'
              AND (variant_id = ? OR variant_id IS NULL)
            ORDER BY (variant_id IS NULL) ASC, is_default DESC, id ASC`,
          [pid, vid]
        );
        return (Array.isArray(rows) ? rows : []).map(mapEligibilityRow);
      }

      const rows = await safeQuery(
        `SELECT id, product_id, variant_id, packaging_id, is_default, status,
                approved_by, approved_at, notes
           FROM packaging_sku_eligibility
          WHERE product_id = ?
            AND variant_id IS NULL
            AND status = 'active'
          ORDER BY is_default DESC, id ASC`,
        [pid]
      );
      return (Array.isArray(rows) ? rows : []).map(mapEligibilityRow);
    },

    async getDefaultEligibility(productId, variantId = null) {
      const rows = await this.listEligibilityForSku(productId, variantId);
      const vid =
        variantId == null || variantId === "" || Number(variantId) === 0
          ? null
          : Number(variantId);

      if (vid != null) {
        const variantDefault = rows.find(
          (row) => row.variantId === vid && row.isDefault && row.status === "active"
        );
        if (variantDefault) return variantDefault;
      }

      const productDefault = rows.find(
        (row) => row.variantId == null && row.isDefault && row.status === "active"
      );
      return productDefault || null;
    },

    /**
     * Admin list — all eligibility rows for one packaging id (active + inactive).
     * Read-only; does not require client-supplied eligibility IDs.
     */
    async listEligibilityForPackaging(packagingId) {
      const key = cleanId(packagingId);
      if (!key) return [];
      const rows = await safeQuery(
        `SELECT id, product_id, variant_id, packaging_id, is_default, status,
                approved_by, approved_at, notes
           FROM packaging_sku_eligibility
          WHERE packaging_id = ?
          ORDER BY (status = 'active') DESC, is_default DESC, id ASC`,
        [key]
      );
      return (Array.isArray(rows) ? rows : []).map(mapEligibilityRow);
    },

    async listMeasurementHistory(packagingId, { limit = 50 } = {}) {
      const key = cleanId(packagingId);
      if (!key) return [];
      const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const rows = await safeQuery(
        `SELECT id, packaging_id, measurement_version, previous_measurement_version,
                action, measurement_status, actor_admin_id, actor_name, created_at
           FROM packaging_measurement_history
          WHERE packaging_id = ?
          ORDER BY measurement_version DESC, id DESC
          LIMIT ?`,
        [key, capped]
      );
      return (Array.isArray(rows) ? rows : []).map(mapHistoryRow);
    },

    async listAuditLog(packagingId, { limit = 50 } = {}) {
      const key = cleanId(packagingId);
      if (!key) return [];
      const capped = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const rows = await safeQuery(
        `SELECT id, created_at, actor_admin_id, action_name, entity_type, entity_id,
                packaging_id, before_summary, after_summary
           FROM packaging_audit_log
          WHERE packaging_id = ?
          ORDER BY id DESC
          LIMIT ?`,
        [key, capped]
      );
      return (Array.isArray(rows) ? rows : []).map(mapAuditRow);
    },
  };
}

/** Fail-closed stub used when packaging repository cannot be constructed. */
export function createUnavailablePackagingRepository(reason = "repository_unavailable") {
  const fail = async () => {
    const error = new Error("Packaging Master repository unavailable");
    error.code = "PACKAGING_REPOSITORY_UNAVAILABLE";
    error.reason = reason;
    throw error;
  };
  return {
    getPackagingById: fail,
    listActiveVerifiedPackaging: fail,
    listAllPackaging: fail,
    getMeasurementVersion: fail,
    listEligibilityForSku: fail,
    getDefaultEligibility: fail,
    listEligibilityForPackaging: fail,
    listMeasurementHistory: fail,
    listAuditLog: fail,
  };
}
