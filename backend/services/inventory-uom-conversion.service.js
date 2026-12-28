import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import {
  loadUnitConfigContext,
  lookupConversionFactor,
  resolveEnteredUnitId,
} from "./inventory-unit-config.js";

function text(value) {
  return String(value ?? "").trim();
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function tableExists(query, table) {
  const rows = await query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [table]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

async function columnExists(query, table, column) {
  const rows = await query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

function sameUnit(left, right) {
  return text(left).toLowerCase() === text(right).toLowerCase();
}

function approvedStatus(value) {
  const status = text(value).toLowerCase();
  return !status || status === "approved" || status === "verified";
}

function factorNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function uniqueFactors(candidates) {
  const factors = [...new Set(candidates.map((row) => String(row.factor)))];
  return factors;
}

async function loadIsolatedConversions(query, { productId, variantId, fromUom, toUom }) {
  if (!(await tableExists(query, "inventory_verified_uom_conversions"))) {
    return { verified: [], unverified: [] };
  }
  const hasVariant = await columnExists(query, "inventory_verified_uom_conversions", "variant_id");
  const hasStatus = await columnExists(query, "inventory_verified_uom_conversions", "approval_status");
  const rows = await query(
    `SELECT product_id, from_uom, to_uom, factor_to_base, verified
            ${hasVariant ? ", variant_id" : ""}
            ${hasStatus ? ", approval_status" : ""}
       FROM inventory_verified_uom_conversions
      WHERE product_id = ?
        AND LOWER(from_uom) = LOWER(?)
        AND LOWER(to_uom) = LOWER(?)`,
    [productId, fromUom, toUom]
  ).catch(() => []);
  const verified = [];
  const unverified = [];
  for (const row of rows) {
    const rowVariant = hasVariant && row.variant_id ? Number(row.variant_id) : null;
    if (variantId && rowVariant && rowVariant !== Number(variantId)) continue;
    const factor = factorNumber(row.factor_to_base);
    const approved = Number(row.verified) === 1 && approvedStatus(hasStatus ? row.approval_status : "approved");
    const candidate = {
      factor,
      source: "inventory_verified_uom_conversions.factor_to_base",
      productId: Number(row.product_id),
      variantId: rowVariant,
      productSpecific: !rowVariant,
      variantSpecific: Boolean(rowVariant),
      approvalStatus: hasStatus ? text(row.approval_status) || (Number(row.verified) === 1 ? "approved" : "unverified") : (Number(row.verified) === 1 ? "approved" : "unverified"),
    };
    if (!approved || factor == null) unverified.push(candidate);
    else verified.push(candidate);
  }
  if (variantId) {
    const variantRows = verified.filter((row) => row.variantId === Number(variantId));
    if (variantRows.length) return { verified: variantRows, unverified };
  }
  return { verified: verified.filter((row) => !row.variantId), unverified };
}

async function loadHistoricalConversion(query, { productId, fromUom, toUom }) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (!detection || detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return { verified: [], unverified: [], reason: detection?.kind === SCHEMA_KIND.STEP43 ? "historical_absent" : (detection?.kind || "unknown") };
  }
  if (detection.conversionFactorSourceVerified !== true) {
    return { verified: [], unverified: [{ approvalStatus: "unverified", source: "product_unit_conversions.factor_to_base" }], reason: "conversion_factor_source_unverified" };
  }
  const context = await loadUnitConfigContext(query, { productId });
  const product = context.products.find((row) => Number(row.id) === Number(productId));
  if (!product) return { verified: [], unverified: [], reason: "unmatched_product" };
  const config = context.configs.find((row) => Number(row.id) === Number(product.active_unit_config_id) && Number(row.is_active) === 1)
    || context.configs.find((row) => Number(row.id) === Number(product.active_unit_config_id));
  if (!config) return { verified: [], unverified: [], reason: "missing_unit_config" };
  const entered = resolveEnteredUnitId(context.aliases, context.units, fromUom);
  const verifiedUnit = resolveEnteredUnitId(context.aliases, context.units, toUom);
  if (!entered.unitId) return { verified: [], unverified: [], reason: entered.reason || "unknown_alias" };
  if (!verifiedUnit.unitId) return { verified: [], unverified: [], reason: verifiedUnit.reason || "unknown_alias" };
  const enteredFactor = lookupConversionFactor(context.conversions, config.id, entered.unitId);
  const verifiedFactor = lookupConversionFactor(context.conversions, config.id, verifiedUnit.unitId);
  if (!enteredFactor.factor || !verifiedFactor.factor) {
    return {
      verified: [],
      unverified: [],
      reason: enteredFactor.reason || verifiedFactor.reason || "missing_conversion_factor",
    };
  }
  const enteredValue = factorNumber(enteredFactor.factor);
  const verifiedValue = factorNumber(verifiedFactor.factor);
  if (enteredValue == null || verifiedValue == null) {
    return { verified: [], unverified: [], reason: "invalid_verified_factor" };
  }
  return {
    verified: [{
      factor: enteredValue / verifiedValue,
      source: "product_unit_conversions.factor_to_base",
      productId: Number(productId),
      variantId: null,
      productSpecific: true,
      variantSpecific: false,
      approvalStatus: "approved",
      configId: Number(config.id),
    }],
    unverified: [],
    reason: null,
  };
}

export async function loadVerifiedUnitFactor(query, { productId, unit } = {}) {
  if (!text(unit)) {
    return { ok: false, blocked: true, reason: "Verified UOM conversion is missing", assumedFactorOne: false };
  }
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    if (detection.conversionFactorSourceVerified !== true) {
      return { ok: false, blocked: true, reason: "UOM conversion is unverified", assumedFactorOne: false };
    }
    const context = await loadUnitConfigContext(query, { productId });
    const product = context.products.find((row) => Number(row.id) === Number(productId));
    if (!product) return { ok: false, blocked: true, reason: "Verified UOM conversion is missing", assumedFactorOne: false };
    const config = context.configs.find((row) => Number(row.id) === Number(product.active_unit_config_id) && Number(row.is_active) === 1)
      || context.configs.find((row) => Number(row.id) === Number(product.active_unit_config_id));
    if (!config) return { ok: false, blocked: true, reason: "Verified UOM conversion is missing", assumedFactorOne: false };
    const resolved = resolveEnteredUnitId(context.aliases, context.units, unit);
    if (!resolved.unitId) {
      return {
        ok: false,
        blocked: true,
        reason: resolved.reason === "ambiguous_alias" ? "UOM conversion is ambiguous" : "Verified UOM conversion is missing",
        assumedFactorOne: false,
      };
    }
    const lookedUp = lookupConversionFactor(context.conversions, config.id, resolved.unitId);
    const factor = factorNumber(lookedUp.factor);
    if (factor == null) {
      return {
        ok: false,
        blocked: true,
        reason: lookedUp.reason === "ambiguous_conversion_factor" ? "UOM conversion is ambiguous" : "Verified UOM conversion is missing",
        assumedFactorOne: false,
      };
    }
    return {
      ok: true,
      blocked: false,
      factor,
      source: "product_unit_conversions.factor_to_base",
      unitConfigVersionId: Number(config.id),
      assumedFactorOne: false,
      reason: null,
    };
  }
  const isolated = await loadIsolatedConversions(query, {
    productId,
    variantId: null,
    fromUom: unit,
    toUom: unit,
  });
  const verified = isolated.verified.filter((row) => row.factor != null);
  if (verified.length === 1) {
    return {
      ok: true,
      blocked: false,
      factor: verified[0].factor,
      source: verified[0].source,
      unitConfigVersionId: null,
      assumedFactorOne: false,
      reason: null,
    };
  }
  if (detection?.kind === SCHEMA_KIND.STEP43) {
    return {
      ok: true,
      blocked: false,
      factor: null,
      source: null,
      unitConfigVersionId: null,
      assumedFactorOne: false,
      reason: null,
    };
  }
  return { ok: false, blocked: true, reason: "Verified UOM conversion is missing", assumedFactorOne: false };
}

export async function loadVerifiedConversion(query, {
  productId,
  variantId = null,
  fromUom,
  toUom,
} = {}) {
  if (sameUnit(fromUom, toUom) && text(fromUom)) {
    return {
      ok: true,
      factor: null,
      source: null,
      converted: false,
      assumedFactorOne: false,
      reason: null,
    };
  }
  if (!text(fromUom) || !text(toUom)) {
    return { ok: false, blocked: true, reason: "Verified UOM conversion is missing", assumedFactorOne: false };
  }
  const isolated = await loadIsolatedConversions(query, { productId, variantId, fromUom, toUom });
  const historical = await loadHistoricalConversion(query, { productId, fromUom, toUom });
  const verified = [...isolated.verified, ...historical.verified].filter((row) => row.factor != null);
  if (!verified.length) {
    if (isolated.unverified.length || historical.unverified.length) {
      return { ok: false, blocked: true, reason: "UOM conversion is unverified", assumedFactorOne: false };
    }
    return {
      ok: false,
      blocked: true,
      reason: historical.reason === "ambiguous_alias" || historical.reason === "ambiguous_conversion_factor"
        ? "UOM conversion is ambiguous"
        : "Verified UOM conversion is missing",
      assumedFactorOne: false,
    };
  }
  const factors = uniqueFactors(verified);
  if (factors.length > 1) {
    return { ok: false, blocked: true, reason: "UOM conversion is ambiguous", assumedFactorOne: false };
  }
  const chosen = verified.find((row) => row.variantSpecific) || verified[0];
  return {
    ok: true,
    blocked: false,
    factor: chosen.factor,
    source: chosen.source,
    productSpecific: chosen.productSpecific,
    variantSpecific: chosen.variantSpecific,
    approvalStatus: chosen.approvalStatus,
    converted: true,
    assumedFactorOne: false,
    reason: null,
  };
}

export async function recordConversionHistory(query, entry = {}) {
  if (!(await tableExists(query, "inventory_verified_uom_conversion_history"))) return { recorded: false };
  await query(
    `INSERT INTO inventory_verified_uom_conversion_history
      (product_id, variant_id, from_uom, to_uom, factor_to_base, approval_status, source, posting_identity, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [
      entry.productId,
      entry.variantId || null,
      text(entry.fromUom),
      text(entry.toUom),
      entry.factor,
      entry.approvalStatus || "approved",
      entry.source || "",
      text(entry.postingIdentity).slice(0, 80) || null,
    ]
  );
  return { recorded: true };
}

export function assertVerifiedConversion(result) {
  if (!result?.ok) throw httpError(result?.reason || "Verified UOM conversion is missing", 422);
  return result;
}
