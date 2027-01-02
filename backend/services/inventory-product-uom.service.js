import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import {
  displayUnitForConfig,
  loadUnitConfigContext,
  lookupConversionFactor,
  resolveEnteredUnitId,
  validateProductUnitConfig,
} from "./inventory-unit-config.js";

function text(value) {
  return String(value || "").trim();
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function unitLabel(unit, aliases = [], units = []) {
  if (!unit) return "";
  const printName = text(unit.print_name);
  const alias = displayUnitForConfig({ main_unit_id: unit.id }, aliases);
  const candidates = [printName !== "---" ? printName : "", alias, text(unit.code), text(unit.normalized_code)].filter(Boolean);
  if (!units.length) return candidates[0] || "";
  return candidates.find((candidate) => resolveEnteredUnitId(aliases, units, candidate).unitId === Number(unit.id)) || candidates[0] || "";
}

async function loadProductRow(query, productId) {
  const rows = await query(
    `SELECT id, sku, name, stock_quantity, active_unit_config_id
       FROM products
      WHERE id = ? AND deleted_at IS NULL
      LIMIT 1`,
    [productId]
  );
  return rows[0] || null;
}

async function loadActiveUnits(query) {
  return query(
    `SELECT id, code, print_name, normalized_code, status
       FROM inventory_unit_master
      WHERE status = 'Active'
      ORDER BY code`
  );
}

async function loadAliases(query) {
  return query(
    "SELECT id, unit_id, alias, normalized_alias, source_system FROM inventory_unit_aliases"
  );
}

export async function readProductUomStatus(query, productId) {
  const id = Number(productId);
  if (!id) throw httpError("Valid product is required", 400);
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind !== SCHEMA_KIND.HISTORICAL) {
    return {
      ready: true,
      blocked: false,
      historical: false,
      reason: null,
      inventoryUom: "",
      baseUnit: "",
      mainUnit: "",
      units: [],
      configurableUnits: [],
      canConfirmIdentity: false,
    };
  }

  const product = await loadProductRow(query, id);
  if (!product) throw httpError("Product was not found", 404);
  const [units, aliases] = await Promise.all([loadActiveUnits(query), loadAliases(query)]);
  const configurableUnits = units.map((unit) => ({
    id: Number(unit.id),
    code: unit.code,
    label: unitLabel(unit, aliases, units),
  }));

  if (product.active_unit_config_id == null || product.active_unit_config_id === "") {
    return {
      ready: false,
      blocked: true,
      historical: true,
      reason: "missing_configuration_pointer",
      inventoryUom: "",
      baseUnit: "",
      mainUnit: "",
      units: [],
      configurableUnits,
      canConfirmIdentity: true,
    };
  }

  const configs = await query(
    `SELECT id, product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
            quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active,
            effective_from, created_by, created_at
       FROM product_unit_config_versions
      WHERE id = ?
      LIMIT 1`,
    [product.active_unit_config_id]
  );
  const config = configs[0] || null;
  const unitIds = new Set(units.map((row) => Number(row.id)));
  const validation = validateProductUnitConfig({ product, config, unitIds });
  if (!validation.ok) {
    return {
      ready: false,
      blocked: true,
      historical: true,
      reason: validation.reason,
      inventoryUom: "",
      baseUnit: "",
      mainUnit: "",
      units: [],
      configurableUnits,
      canConfirmIdentity: false,
    };
  }

  const conversions = await query(
    `SELECT id, config_version_id, unit_id, factor_to_base
       FROM product_unit_conversions
      WHERE config_version_id = ?`,
    [config.id]
  );
  const convertible = [];
  for (const unit of units) {
    const lookedUp = lookupConversionFactor(conversions, config.id, unit.id);
    if (!lookedUp.factor) continue;
    convertible.push({
      unitId: Number(unit.id),
      code: unit.code,
      label: unitLabel(unit, aliases, units),
      factorToBase: lookedUp.factor,
      aliases: [...new Set([unit.print_name, unit.normalized_code, ...aliases.filter((row) => Number(row.unit_id) === Number(unit.id)).flatMap((row) => [row.alias, row.normalized_alias])]
        .map(text)
        .filter((name) => name && resolveEnteredUnitId(aliases, units, name).unitId === Number(unit.id)))],
      identity: Number(unit.id) === Number(config.base_unit_id) && lookedUp.factor === "1.0000000000",
    });
  }
  const baseUnit = units.find((row) => Number(row.id) === Number(config.base_unit_id));
  const mainUnit = units.find((row) => Number(row.id) === Number(config.main_unit_id));
  const preferredUnit = convertible.find((row) => row.unitId === Number(config.main_unit_id))
    || convertible.find((row) => row.unitId === Number(config.base_unit_id))
    || convertible[0];
  const inventoryUom = preferredUnit?.label || unitLabel(mainUnit, aliases, units) || displayUnitForConfig(config, aliases);
  if (!convertible.length) {
    return {
      ready: false,
      blocked: true,
      historical: true,
      reason: "missing_conversion_factor",
      inventoryUom,
      baseUnit: unitLabel(baseUnit, aliases, units),
      mainUnit: unitLabel(mainUnit, aliases, units),
      units: [],
      configurableUnits,
      canConfirmIdentity: false,
      unitConfigVersionId: Number(config.id),
    };
  }
  return {
    ready: true,
    blocked: false,
    historical: true,
    reason: null,
    inventoryUom,
    baseUnit: unitLabel(baseUnit, aliases, units),
    mainUnit: unitLabel(mainUnit, aliases, units),
    units: convertible,
    configurableUnits: [],
    canConfirmIdentity: false,
    unitConfigVersionId: Number(config.id),
  };
}

export async function confirmProductBaseUnit(query, input = {}) {
  const productId = Number(input.productId);
  const unitId = Number(input.unitId);
  const reason = text(input.reason);
  if (!productId) throw httpError("Valid product is required", 400);
  if (input.confirmed !== true && input.confirmed !== "true") {
    throw httpError("Confirm the product stock unit before saving a 1:1 base conversion", 400);
  }
  if (!unitId) throw httpError("Select the product stock unit", 400);
  if (!reason) throw httpError("A reason is required to confirm the product stock unit", 400);

  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind !== SCHEMA_KIND.HISTORICAL) {
    throw httpError("Verified unit configuration is available only for the historical inventory schema", 409);
  }

  await query("SELECT id FROM products WHERE id = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE", [productId]);
  const product = await loadProductRow(query, productId);
  if (!product) throw httpError("Product was not found", 404);

  const existing = await readProductUomStatus(query, productId);
  if (existing.ready) {
    const selected = existing.units.find((row) => Number(row.unitId) === unitId);
    if (selected?.identity) {
      return { duplicate: true, status: existing, message: "Verified unit configuration already exists" };
    }
    throw httpError("This product already has a verified unit configuration", 409);
  }
  if (!existing.canConfirmIdentity) {
    throw httpError("This product unit configuration needs review before it can be changed", 409);
  }

  const units = await loadActiveUnits(query);
  const aliases = await loadAliases(query);
  const unit = units.find((row) => Number(row.id) === unitId);
  if (!unit) throw httpError("Select an active inventory unit", 400);
  const resolved = resolveEnteredUnitId(aliases, units, unitLabel(unit, aliases, units) || unit.code);
  if (resolved.unitId !== unitId) throw httpError("Selected unit could not be verified", 422);

  const versions = await query(
    "SELECT COALESCE(MAX(version_no), 0) AS version_no FROM product_unit_config_versions WHERE product_id = ?",
    [productId]
  );
  const versionNo = Number(versions[0]?.version_no || 0) + 1;
  const inserted = await query(
    `INSERT INTO product_unit_config_versions
      (product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
       quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active, effective_from, created_by)
     VALUES (?, ?, ?, ?, ?, NULL, 6, 0.000001, 1, 'manual', ?, 1, NOW(), ?)`,
    [productId, versionNo, unitId, unitId, unitId, reason.slice(0, 500), input.actorId || null]
  );
  const configId = Number(inserted.insertId);
  if (!configId) throw httpError("Unit configuration was not saved", 500);
  await query(
    `INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base)
     VALUES (?, ?, 1.0000000000)`,
    [configId, unitId]
  );
  const updated = await query(
    `UPDATE products
        SET active_unit_config_id = ?
      WHERE id = ? AND deleted_at IS NULL AND active_unit_config_id IS NULL`,
    [configId, productId]
  );
  if (!updated.affectedRows) {
    throw httpError("This product already has a verified unit configuration", 409);
  }
  const status = await readProductUomStatus(query, productId);
  return {
    duplicate: false,
    status,
    message: "Verified base unit confirmed with a 1:1 conversion",
    stockQuantity: product.stock_quantity,
  };
}

export function summarizeProductUom(context, productIds = []) {
  const result = new Map();
  if (context?.detection?.kind !== SCHEMA_KIND.HISTORICAL) return result;
  const units = (context.units || []).filter((unit) => text(unit.status).toLowerCase() === "active");
  const aliases = context.aliases || [];
  const unitIds = new Set(units.map((unit) => Number(unit.id)));
  const labels = new Map(units.map((unit) => [Number(unit.id), unitLabel(unit, aliases, context.units || [])]));
  const namesByUnit = new Map(units.map((unit) => [Number(unit.id), [...new Set(
    [unit.print_name, unit.normalized_code, ...aliases.filter((row) => Number(row.unit_id) === Number(unit.id)).flatMap((row) => [row.alias, row.normalized_alias])]
      .map(text)
      .filter((name) => name && resolveEnteredUnitId(aliases, context.units || [], name).unitId === Number(unit.id))
  )]]));
  const products = new Map((context.products || []).map((row) => [Number(row.id), row]));
  const configs = new Map((context.configs || []).map((row) => [Number(row.id), row]));
  const conversions = new Map();
  for (const row of context.conversions || []) {
    const key = Number(row.config_version_id);
    if (!conversions.has(key)) conversions.set(key, []);
    conversions.get(key).push(row);
  }
  for (const rawId of productIds) {
    const id = Number(rawId);
    const product = products.get(id);
    const config = configs.get(Number(product?.active_unit_config_id));
    const validation = validateProductUnitConfig({ product, config, unitIds });
    if (!validation.ok) {
      result.set(id, { ready: false, reason: validation.reason, inventoryUom: "", baseUnit: "", units: [] });
      continue;
    }
    const rows = conversions.get(Number(config.id)) || [];
    const convertible = units.flatMap((unit) => {
      const factor = lookupConversionFactor(rows, config.id, unit.id).factor;
      if (!factor) return [];
      return [{ unitId: Number(unit.id), code: unit.code, label: labels.get(Number(unit.id)), aliases: namesByUnit.get(Number(unit.id)), factorToBase: factor }];
    });
    const preferred = convertible.find((unit) => unit.unitId === Number(config.main_unit_id))
      || convertible.find((unit) => unit.unitId === Number(config.base_unit_id))
      || convertible[0];
    result.set(id, {
      ready: Boolean(preferred),
      reason: preferred ? null : "missing_conversion_factor",
      inventoryUom: preferred?.label || "",
      baseUnit: labels.get(Number(config.base_unit_id)) || "",
      units: convertible,
    });
  }
  return result;
}

export async function readProductUomSummaries(query, productIds = []) {
  const context = await loadUnitConfigContext(query).catch(() => null);
  return summarizeProductUom(context, productIds);
}

export async function listMissingProductUom(query, { q = "", status = "", page = 1, limit = 50 } = {}) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind !== SCHEMA_KIND.HISTORICAL) {
    return { historical: false, total: 0, missingTotal: 0, page: 1, limit: 50, products: [], units: [] };
  }
  const size = Math.min(100, Math.max(1, Number(limit) || 50));
  const current = Math.max(1, Math.floor(Number(page) || 1));
  const where = ["deleted_at IS NULL", "active_unit_config_id IS NULL"];
  const values = [];
  const needle = text(q);
  if (needle) {
    where.push("(sku LIKE ? OR name LIKE ?)");
    values.push(`%${needle}%`, `%${needle}%`);
  }
  const [statusColumn] = await query(
    "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'status'"
  );
  const hasStatus = Number(statusColumn?.n || 0) > 0;
  if (hasStatus && ["Active", "Inactive"].includes(text(status))) {
    where.push("status = ?");
    values.push(text(status));
  }
  const clause = where.join(" AND ");
  const [missing] = await query("SELECT COUNT(*) AS n FROM products WHERE deleted_at IS NULL AND active_unit_config_id IS NULL");
  const [filtered] = await query(`SELECT COUNT(*) AS n FROM products WHERE ${clause}`, values);
  const products = await query(
    `SELECT id, sku, name${hasStatus ? ", status" : ""} FROM products WHERE ${clause} ORDER BY id LIMIT ${size} OFFSET ${(current - 1) * size}`,
    values
  );
  const [units, aliases] = await Promise.all([loadActiveUnits(query), loadAliases(query)]);
  return {
    historical: true,
    total: Number(filtered?.n || 0),
    missingTotal: Number(missing?.n || 0),
    page: current,
    limit: size,
    products: products.map((row) => ({ id: Number(row.id), sku: row.sku || "", name: row.name || "", status: row.status || "" })),
    units: units.map((unit) => ({ id: Number(unit.id), code: unit.code, label: unitLabel(unit, aliases, units) })),
  };
}

export async function confirmProductBaseUnitsBulk(query, input = {}) {
  if (input.confirmed !== true && input.confirmed !== "true") {
    throw httpError("Confirm that each selected product's stock unit was verified", 400);
  }
  const reason = text(input.reason);
  if (!reason) throw httpError("A reason is required to confirm product stock units", 400);
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) throw httpError("Select at least one product and its stock unit", 400);
  if (items.length > 100) throw httpError("Confirm at most 100 products at a time", 400);
  const seen = new Set();
  const planned = items.map((item) => {
    const productId = Number(item?.productId || item?.product_id);
    const unitId = Number(item?.unitId || item?.unit_id);
    if (!productId) throw httpError("Valid product is required", 400);
    if (!unitId) throw httpError(`Select the verified stock unit for product ${productId}`, 400);
    if (seen.has(productId)) throw httpError(`Product ${productId} is listed more than once`, 400);
    seen.add(productId);
    return { productId, unitId };
  }).sort((left, right) => left.productId - right.productId);
  const results = [];
  for (const item of planned) {
    try {
      const saved = await confirmProductBaseUnit(query, { ...item, confirmed: true, reason, actorId: input.actorId });
      results.push({ productId: item.productId, unitId: item.unitId, inventoryUom: saved.status?.inventoryUom || "", duplicate: saved.duplicate === true });
    } catch (error) {
      if (error?.status) error.message = `Product ${item.productId}: ${error.message}`;
      throw error;
    }
  }
  return {
    results,
    confirmed: results.filter((row) => !row.duplicate).length,
    duplicates: results.filter((row) => row.duplicate).length,
  };
}
