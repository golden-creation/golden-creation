import { asRowQuery, detectInventorySchema, isHistoricalSchema, SCHEMA_KIND } from "./inventory-schema-compat.js";

function text(value) {
  return String(value || "").trim();
}

export function normalizeUnitAlias(value) {
  return text(value).toLowerCase().replace(/\s+/g, " ");
}

export function compactUnitAlias(value) {
  return normalizeUnitAlias(value).replace(/[.\s]/g, "");
}

function uniqueResolvedUnitId(unitIds, missingReason) {
  const ids = [...new Set(unitIds.filter((id) => Number.isFinite(id) && id > 0))];
  if (!ids.length) return { unitId: null, reason: missingReason };
  if (ids.length > 1) return { unitId: null, reason: "ambiguous_alias" };
  return { unitId: ids[0], reason: null };
}

const VERIFIED_FACTOR_SOURCES = new Set([
  "busy_stock_snapshot_lines.factor_to_base",
  "product_unit_conversions.factor_to_base",
  "inventory_transfer_lines.factor_to_base",
  "inventory_verified_uom_conversions.factor_to_base",
]);

function decimalText(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "object" && value !== null && typeof value.toString === "function") {
    return String(value.toString()).trim();
  }
  return String(value).trim();
}

function decimalToScaled(value, scale) {
  if (value === null || value === undefined || value === "") return null;
  const raw = decimalText(value);
  const match = raw.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const fraction = match[3] || "";
  if (fraction.length > scale && /[1-9]/.test(fraction.slice(scale))) return null;
  const padded = `${fraction}${"0".repeat(scale)}`.slice(0, scale);
  const digits = `${match[2]}${padded}`.replace(/^0+(?=\d)/, "") || "0";
  const scaled = BigInt(digits);
  return match[1] ? -scaled : scaled;
}

function scaledToDecimal(value, scale) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const digits = absolute.toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, -scale) || "0";
  const fraction = scale ? digits.slice(-scale) : "";
  return `${negative ? "-" : ""}${whole}${scale ? `.${fraction}` : ""}`;
}

function roundScaled(value, fromScale, toScale) {
  if (fromScale === toScale) return value;
  if (fromScale < toScale) return value * (10n ** BigInt(toScale - fromScale));
  const divisor = 10n ** BigInt(fromScale - toScale);
  const half = divisor / 2n;
  if (value >= 0n) return (value + half) / divisor;
  return (value - half) / divisor;
}

export function multiplyDecimal(left, right, { leftScale = 6, rightScale = 10, resultScale = 6 } = {}) {
  const leftScaled = decimalToScaled(left, leftScale);
  const rightScaled = decimalToScaled(right, rightScale);
  if (leftScaled === null || rightScaled === null) return null;
  return scaledToDecimal(roundScaled(leftScaled * rightScaled, leftScale + rightScale, resultScale), resultScale);
}

export function divideDecimal(left, right, { leftScale = 6, rightScale = 10, resultScale = 6 } = {}) {
  const leftScaled = decimalToScaled(left, leftScale);
  const rightScaled = decimalToScaled(right, rightScale);
  if (leftScaled === null || rightScaled === null || rightScaled === 0n) return null;
  const numerator = leftScaled * (10n ** BigInt(rightScale + resultScale));
  const denominator = rightScaled * (10n ** BigInt(leftScale));
  const half = denominator / 2n;
  const rounded = numerator >= 0n ? (numerator + half) / denominator : (numerator - half) / denominator;
  return scaledToDecimal(rounded, resultScale);
}

export function quantityPolicyAllows(quantity, config) {
  if (quantity === null || quantity === undefined || quantity === "") return { ok: true, reason: null };
  if (!config) return { ok: false, reason: "missing_configuration" };
  const amount = decimalToScaled(quantity, 6);
  if (amount === null) return { ok: false, reason: "invalid_quantity" };
  const whole = amount / 1000000n;
  const fractional = amount !== whole * 1000000n;
  if (fractional && Number(config.allow_fractional) !== 1) {
    return { ok: false, reason: "fractional_quantity_blocked" };
  }
  const precision = Number(config.quantity_precision);
  if (Number.isInteger(precision) && precision >= 0 && precision < 6) {
    const precisionScale = 10n ** BigInt(6 - precision);
    if (amount % precisionScale !== 0n) return { ok: false, reason: "quantity_precision_exceeded" };
  }
  const increment = decimalToScaled(config.quantity_increment, 6);
  if (increment !== null && increment > 0n && amount % increment !== 0n) {
    return { ok: false, reason: "quantity_increment_mismatch" };
  }
  return { ok: true, reason: null };
}

export function convertWithVerifiedFactor({
  quantity,
  factorToBase,
  source,
  expectedBaseQuantity = null,
} = {}) {
  if (!VERIFIED_FACTOR_SOURCES.has(source)) {
    return {
      ok: false,
      blocked: true,
      reason: "conversion_factor_source_unverified",
      baseQuantity: null,
    };
  }
  const factor = decimalToScaled(factorToBase, 10);
  if (factor === null || factor <= 0n) {
    return { ok: false, blocked: true, reason: "invalid_verified_factor", baseQuantity: null };
  }
  const baseQuantity = multiplyDecimal(quantity, factorToBase, {
    leftScale: 6,
    rightScale: 10,
    resultScale: 6,
  });
  if (baseQuantity === null) {
    return { ok: false, blocked: true, reason: "invalid_verified_factor", baseQuantity: null };
  }
  if (expectedBaseQuantity !== null && expectedBaseQuantity !== undefined && expectedBaseQuantity !== "") {
    const expected = decimalToScaled(expectedBaseQuantity, 6);
    const actual = decimalToScaled(baseQuantity, 6);
    if (expected === null || actual === null || expected !== actual) {
      return { ok: false, blocked: true, reason: "stored_base_quantity_mismatch", baseQuantity: null };
    }
  }
  return {
    ok: true,
    blocked: false,
    reason: null,
    baseQuantity,
    factorToBase: scaledToDecimal(factor, 10),
    source,
  };
}

export function convertBaseToWebsiteQuantity({
  baseQuantity,
  websiteFactorToBase,
  source = "product_unit_conversions.factor_to_base",
} = {}) {
  if (source !== "product_unit_conversions.factor_to_base") {
    return { ok: false, blocked: true, reason: "conversion_factor_source_unverified", websiteQuantity: null };
  }
  const factor = decimalToScaled(websiteFactorToBase, 10);
  if (factor === null || factor <= 0n) {
    return { ok: false, blocked: true, reason: "invalid_verified_factor", websiteQuantity: null };
  }
  const websiteQuantity = divideDecimal(baseQuantity, websiteFactorToBase, {
    leftScale: 6,
    rightScale: 10,
    resultScale: 6,
  });
  if (websiteQuantity === null) {
    return { ok: false, blocked: true, reason: "invalid_verified_factor", websiteQuantity: null };
  }
  return { ok: true, blocked: false, reason: null, websiteQuantity, websiteFactorToBase: scaledToDecimal(factor, 10), source };
}

export function validateProductUnitConfig({ product, config, unitIds = new Set() } = {}) {
  if (!product) return { ok: false, reason: "missing_product" };
  if (product.active_unit_config_id == null || product.active_unit_config_id === "") {
    return { ok: false, reason: "missing_configuration_pointer" };
  }
  if (!config) return { ok: false, reason: "orphan_configuration_reference" };
  if (Number(config.product_id) !== Number(product.id)) {
    return { ok: false, reason: "configuration_product_mismatch" };
  }
  if (Number(config.is_active) !== 1) return { ok: false, reason: "inactive_configuration" };
  for (const field of ["main_unit_id", "base_unit_id", "website_unit_id"]) {
    const unitId = Number(config[field]);
    if (!Number.isFinite(unitId) || unitId <= 0) return { ok: false, reason: `invalid_${field}` };
    if (unitIds.size && !unitIds.has(unitId)) return { ok: false, reason: `unknown_${field}` };
  }
  return { ok: true, reason: null };
}

export async function loadUnitConfigContext(queryLike, { productId = null } = {}) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (!isHistoricalSchema(detection) && detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return { detection, units: [], aliases: [], configs: [], products: [], conversions: [] };
  }
  const units = await query(
    "SELECT id, code, print_name, normalized_code, measurement_category, status, created_by, created_at, updated_at FROM inventory_unit_master"
  );
  const aliases = await query(
    "SELECT id, unit_id, alias, normalized_alias, source_system FROM inventory_unit_aliases"
  );
  const scoped = Number(productId) > 0 ? Number(productId) : null;
  const configSql = `SELECT id, product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
            quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active,
            effective_from, created_by, created_at
       FROM product_unit_config_versions`;
  const productSql = `SELECT id, sku, stock_quantity, active_unit_config_id, busy_snapshot_at, inventory_group, inventory_imported
       FROM products
      WHERE deleted_at IS NULL`;
  const conversionSql = `SELECT id, config_version_id, unit_id, factor_to_base, created_at
         FROM product_unit_conversions`;
  if (scoped) {
    const products = await query(`${productSql} AND id = ?`, [scoped]);
    const configId = Number(products.find((row) => Number(row.id) === scoped)?.active_unit_config_id) || 0;
    const configs = configId ? await query(`${configSql} WHERE id = ?`, [configId]) : [];
    const conversions = configId && detection.tables?.product_unit_conversions
      ? await query(`${conversionSql} WHERE config_version_id = ?`, [configId])
      : [];
    return { detection, units, aliases, configs, products, conversions };
  }
  const configs = await query(configSql);
  const products = await query(productSql);
  const conversions = detection.tables?.product_unit_conversions ? await query(conversionSql) : [];
  return { detection, units, aliases, configs, products, conversions };
}

export function resolveAliasUnitId(aliases, busyUom) {
  const needle = normalizeUnitAlias(busyUom);
  if (!needle) return { unitId: null, reason: "missing_busy_unit" };
  const rows = Array.isArray(aliases) ? aliases : [];
  const exact = uniqueResolvedUnitId(
    rows
      .filter((row) => normalizeUnitAlias(row.normalized_alias || row.alias) === needle)
      .map((row) => Number(row.unit_id)),
    "unknown_alias"
  );
  if (exact.unitId || exact.reason === "ambiguous_alias") return exact;
  const compact = compactUnitAlias(busyUom);
  if (!compact) return { unitId: null, reason: "unknown_alias" };
  return uniqueResolvedUnitId(
    rows
      .filter((row) => compactUnitAlias(row.normalized_alias || row.alias) === compact || compactUnitAlias(row.alias) === compact)
      .map((row) => Number(row.unit_id)),
    "unknown_alias"
  );
}

export function resolveEnteredUnitId(aliases, units, enteredUom) {
  const alias = resolveAliasUnitId(aliases, enteredUom);
  if (alias.unitId || alias.reason === "ambiguous_alias" || alias.reason === "missing_busy_unit") return alias;
  const compact = compactUnitAlias(enteredUom);
  if (!compact) return { unitId: null, reason: "unknown_alias" };
  return uniqueResolvedUnitId(
    (Array.isArray(units) ? units : [])
      .filter((row) => {
        const status = text(row.status).toLowerCase();
        if (status && status !== "active") return false;
        return [row.code, row.print_name, row.normalized_code].some((value) => compactUnitAlias(value) === compact);
      })
      .map((row) => Number(row.id)),
    "unknown_alias"
  );
}

export function displayUnitForConfig(config, aliases) {
  if (!config) return "";
  const unitId = Number(config.main_unit_id);
  const matches = aliases.filter((row) => Number(row.unit_id) === unitId);
  const busy = matches.find((row) => String(row.source_system || "").toLowerCase() === "busy");
  return text((busy || matches[0] || {}).alias);
}

export function uomFromUnitConfigContext(context, productId) {
  if (!context || context.detection?.kind !== SCHEMA_KIND.HISTORICAL) {
    return { uom: "", source: "step43_item_map", blocked: false };
  }
  const product = context.products.find((row) => Number(row.id) === Number(productId));
  const config = context.configs.find((row) => Number(row.id) === Number(product?.active_unit_config_id));
  const unitIds = new Set(context.units.map((row) => Number(row.id)));
  const validation = validateProductUnitConfig({ product, config, unitIds });
  if (!validation.ok) return { uom: "", source: "product_unit_config_versions", blocked: true, reason: validation.reason };
  return {
    uom: displayUnitForConfig(config, context.aliases),
    source: "product_unit_config_versions",
    blocked: false,
    config,
  };
}

export async function loadProductInventoryUom(queryLike, productId) {
  const context = await loadUnitConfigContext(queryLike, { productId });
  if (context.detection.kind === SCHEMA_KIND.STEP43 || context.detection.kind === SCHEMA_KIND.ABSENT) {
    return { uom: "", source: "step43_item_map", blocked: false };
  }
  if (context.detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return { uom: "", source: "schema_blocked", blocked: true, reason: context.detection.kind };
  }
  const product = context.products.find((row) => Number(row.id) === Number(productId));
  const config = context.configs.find((row) => Number(row.id) === Number(product?.active_unit_config_id));
  const unitIds = new Set(context.units.map((row) => Number(row.id)));
  const validation = validateProductUnitConfig({ product, config, unitIds });
  if (!validation.ok) return { uom: "", source: "product_unit_config_versions", blocked: true, reason: validation.reason };
  return {
    uom: displayUnitForConfig(config, context.aliases),
    source: "product_unit_config_versions",
    blocked: false,
    config,
  };
}

export function lookupConversionFactor(conversions, configVersionId, unitId) {
  const matches = conversions.filter((row) =>
    Number(row.config_version_id) === Number(configVersionId)
    && Number(row.unit_id) === Number(unitId)
  );
  if (!matches.length) return { factor: null, reason: "missing_conversion_factor" };
  if (matches.length > 1) return { factor: null, reason: "ambiguous_conversion_factor" };
  const factor = decimalToScaled(matches[0].factor_to_base, 10);
  if (factor === null || factor <= 0n) return { factor: null, reason: "invalid_verified_factor" };
  return { factor: scaledToDecimal(factor, 10), reason: null, row: matches[0] };
}

export function resolveProductUnitConversion({
  sku = null,
  productId = null,
  enteredUnit,
  enteredQuantity,
  products = [],
  configs = [],
  aliases = [],
  units = [],
  conversions = [],
} = {}) {
  const unitIds = new Set(units.map((row) => Number(row.id)));
  let matches = [];
  if (sku != null && String(sku).trim() !== "") {
    matches = products.filter((row) => text(row.sku) === text(sku));
  } else if (productId != null) {
    matches = products.filter((row) => Number(row.id) === Number(productId));
  }
  if (matches.length !== 1) {
    return { ok: false, blocked: true, reason: matches.length ? "ambiguous_catalog_identity" : "unmatched_sku" };
  }
  const product = matches[0];
  if (productId != null && Number(product.id) !== Number(productId)) {
    return { ok: false, blocked: true, reason: "configuration_product_mismatch" };
  }
  const config = configs.find((row) => Number(row.id) === Number(product.active_unit_config_id));
  const validation = validateProductUnitConfig({ product, config, unitIds });
  if (!validation.ok) return { ok: false, blocked: true, reason: validation.reason };
  const policy = quantityPolicyAllows(enteredQuantity, config);
  if (!policy.ok) return { ok: false, blocked: true, reason: policy.reason };
  const alias = resolveAliasUnitId(aliases, enteredUnit);
  if (!alias.unitId) return { ok: false, blocked: true, reason: alias.reason };
  if (!unitIds.has(Number(alias.unitId))) return { ok: false, blocked: true, reason: "unknown_unit" };
  const enteredFactor = lookupConversionFactor(conversions, config.id, alias.unitId);
  if (!enteredFactor.factor) return { ok: false, blocked: true, reason: enteredFactor.reason };
  const websiteFactor = lookupConversionFactor(conversions, config.id, config.website_unit_id);
  if (!websiteFactor.factor) return { ok: false, blocked: true, reason: websiteFactor.reason === "missing_conversion_factor" ? "missing_website_conversion_factor" : websiteFactor.reason };
  const converted = convertWithVerifiedFactor({
    quantity: enteredQuantity,
    factorToBase: enteredFactor.factor,
    source: "product_unit_conversions.factor_to_base",
  });
  if (!converted.ok) return converted;
  const website = convertBaseToWebsiteQuantity({
    baseQuantity: converted.baseQuantity,
    websiteFactorToBase: websiteFactor.factor,
  });
  if (!website.ok) return website;
  return {
    ok: true,
    blocked: false,
    reason: null,
    productId: Number(product.id),
    sku: text(product.sku),
    configId: Number(config.id),
    enteredUnit: text(enteredUnit),
    enteredUnitId: Number(alias.unitId),
    enteredQuantity: scaledToDecimal(decimalToScaled(enteredQuantity, 6), 6),
    factorToBase: enteredFactor.factor,
    baseQuantity: converted.baseQuantity,
    websiteUnitId: Number(config.website_unit_id),
    websiteFactorToBase: websiteFactor.factor,
    websiteQuantity: website.websiteQuantity,
    websitePriceUnchanged: true,
    source: "product_unit_conversions.factor_to_base",
  };
}

export async function resolveProductUnitConversionFromQuery(queryLike, request = {}) {
  const context = await loadUnitConfigContext(queryLike);
  if (context.detection.kind !== SCHEMA_KIND.HISTORICAL || context.detection.conversionFactorSourceVerified !== true) {
    return { ok: false, blocked: true, reason: "conversion_factor_source_unverified" };
  }
  return resolveProductUnitConversion({ ...request, ...context });
}

export function reconcileUomMappingsAgainstExistingConfig({
  proposed = [],
  products = [],
  configs = [],
  aliases = [],
  units = [],
  conversions = [],
} = {}) {
  const unitIds = new Set(units.map((row) => Number(row.id)));
  const productBySku = new Map();
  for (const product of products) {
    const sku = text(product.sku);
    if (!sku) continue;
    const current = productBySku.get(sku) || [];
    current.push(product);
    productBySku.set(sku, current);
  }
  const configById = new Map(configs.map((row) => [Number(row.id), row]));
  const reconciled = [];
  const blocked = [];

  for (const row of proposed) {
    const sku = text(row.sku);
    const matches = productBySku.get(sku) || [];
    if (matches.length !== 1) {
      blocked.push({ sku, busyUom: row.busyUom, reason: matches.length ? "ambiguous_catalog_identity" : "unmatched_sku" });
      continue;
    }
    const product = matches[0];
    if (product.active_unit_config_id == null) {
      blocked.push({ sku, busyUom: row.busyUom, reason: "missing_configuration_pointer", createConfiguration: false });
      continue;
    }
    const config = configById.get(Number(product.active_unit_config_id));
    const validation = validateProductUnitConfig({ product, config, unitIds });
    if (!validation.ok) {
      blocked.push({ sku, busyUom: row.busyUom, reason: validation.reason, createConfiguration: false });
      continue;
    }
    const alias = resolveAliasUnitId(aliases, row.busyUom);
    if (!alias.unitId) {
      blocked.push({ sku, busyUom: row.busyUom, reason: alias.reason, createConfiguration: false });
      continue;
    }
    const compatible = [config.main_unit_id, config.website_unit_id, config.base_unit_id]
      .map((value) => Number(value))
      .includes(Number(alias.unitId));
    if (!compatible) {
      blocked.push({ sku, busyUom: row.busyUom, reason: "configured_unit_mismatch", createConfiguration: false });
      continue;
    }
    const factor = lookupConversionFactor(conversions, config.id, alias.unitId);
    if (!factor.factor) {
      blocked.push({ sku, busyUom: row.busyUom, reason: factor.reason, createConfiguration: false });
      continue;
    }
    reconciled.push({
      sku,
      busyUom: row.busyUom,
      productId: Number(product.id),
      configId: Number(config.id),
      mainUnitId: Number(config.main_unit_id),
      websitePriceUnchanged: true,
      conversionFactorSource: "product_unit_conversions.factor_to_base",
      factorToBase: factor.factor,
      conversionBlocked: false,
      persistence: "requires_explicit_owner_approval",
    });
  }

  return {
    reconciled,
    blocked,
    reconciledCount: reconciled.length,
    blockedCount: blocked.length,
    applied: false,
    catalogChanged: false,
    configurationsCreated: 0,
    websitePricesChanged: false,
    conversionFactorsChanged: false,
  };
}
