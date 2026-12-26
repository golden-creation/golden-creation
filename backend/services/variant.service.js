import db from "../config/db.js";
import { parsePurchaseCost, readPurchaseCostInput } from "./purchase-cost.service.js";

function dbQuery(sql, values = [], connection = db) {
  const client = connection && typeof connection.query === "function" ? connection : db;
  return new Promise((resolve, reject) => {
    client.query(sql, values, (error, results) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(results);
    });
  });
}

function cleanString(value) {
  return String(value || "").trim();
}

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

function parseJson(value, fallbackValue = null) {
  if (!value) return fallbackValue;
  if (typeof value === "object") return value;

  try {
    return JSON.parse(value);
  } catch {
    return fallbackValue;
  }
}

const CONFIDENTIAL_COST_KEYS = [
  "cost_price",
  "costPrice",
  "purchase_price",
  "purchasePrice",
  "purchase_cost",
  "purchaseCost",
];

export function stripConfidentialCostFields(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripConfidentialCostFields(item));
  }
  if (!value || typeof value !== "object" || value instanceof Date) {
    return value;
  }

  const next = {};
  for (const [key, nested] of Object.entries(value)) {
    if (CONFIDENTIAL_COST_KEYS.includes(key)) continue;
    next[key] = stripConfidentialCostFields(nested);
  }
  return next;
}

function normalizeVariantRow(row = {}, { includeCost = false } = {}) {
  const optionRows = cleanString(row.options_text)
    ? cleanString(row.options_text)
        .split("||")
        .map((item) => {
          const [optionId, optionName, valueId, value] = item.split("::");
          return {
            optionId: Number(optionId) || null,
            optionName: cleanString(optionName),
            valueId: Number(valueId) || null,
            value: cleanString(value),
          };
        })
    : parseJson(row.options_json, []);
  const options = Array.isArray(optionRows)
    ? optionRows
        .map((option) => ({
          optionId: Number(option.optionId || option.option_id) || null,
          optionName: cleanString(option.optionName || option.option_name),
          valueId: Number(option.valueId || option.value_id) || null,
          value: cleanString(option.value),
        }))
        .filter((option) => option.optionName && option.value)
    : [];

  return {
    id: Number(row.id),
    product_id: Number(row.product_id),
    productId: Number(row.product_id),
    sku: row.sku || "",
    barcode: row.barcode || "",
    price: Number(row.price || 0),
    compare_price: row.compare_price === null ? null : Number(row.compare_price || 0),
    comparePrice: row.compare_price === null ? null : Number(row.compare_price || 0),
    ...(includeCost
      ? {
          cost_price: row.cost_price === null ? null : Number(row.cost_price || 0),
          costPrice: row.cost_price === null ? null : Number(row.cost_price || 0),
        }
      : {}),
    stock: Number(row.stock || 0),
    weight: row.weight === null ? null : Number(row.weight || 0),
    weight_unit: row.weight_unit || "",
    weightUnit: row.weight_unit || "",
    dimensions: parseJson(row.dimensions, row.dimensions || null),
    specifications: parseJson(row.specifications, row.specifications || null),
    image: row.image || "",
    status: row.status || "Active",
    visibility: row.visibility || "Visible",
    is_default: Boolean(row.is_default),
    isDefault: Boolean(row.is_default),
    created_at: row.created_at,
    updated_at: row.updated_at,
    options,
    optionSummary: options.map((option) => `${option.optionName}: ${option.value}`).join(" / "),
  };
}

function normalizeOptionPayload(option = {}) {
  const name = cleanString(option.name || option.optionName || option.label);
  const values = Array.isArray(option.values)
    ? option.values
    : cleanString(option.valuesText || option.value || "")
        .split(",")
        .map((item) => item.trim());

  return {
    name,
    values: [...new Set(values.map(cleanString).filter(Boolean))],
  };
}

async function ensureOption(name, connection = db) {
  const optionName = cleanString(name);
  if (!optionName) return null;

  await dbQuery(
    `
      INSERT INTO variant_options (name)
      VALUES (?)
      ON DUPLICATE KEY UPDATE name = VALUES(name)
    `,
    [optionName],
    connection
  );

  const rows = await dbQuery("SELECT id, name FROM variant_options WHERE name = ? LIMIT 1", [optionName], connection);
  return rows[0] || null;
}

async function ensureOptionValue(optionId, value, connection = db) {
  const optionValue = cleanString(value);
  if (!optionId || !optionValue) return null;

  await dbQuery(
    `
      INSERT INTO variant_option_values (option_id, value)
      VALUES (?, ?)
      ON DUPLICATE KEY UPDATE value = VALUES(value)
    `,
    [optionId, optionValue],
    connection
  );

  const rows = await dbQuery(
    "SELECT id, option_id, value FROM variant_option_values WHERE option_id = ? AND value = ? LIMIT 1",
    [optionId, optionValue],
    connection
  );
  return rows[0] || null;
}

export async function getProductVariants(productId, { includeCost = false, connection = db } = {}) {
  const rows = await dbQuery(
    `
      SELECT
        pv.*,
        GROUP_CONCAT(
          DISTINCT
          CASE
            WHEN vo.id IS NULL THEN NULL
            ELSE CONCAT_WS('::', vo.id, vo.name, vov.id, vov.value)
          END
          ORDER BY vo.id
          SEPARATOR '||'
        ) AS options_text
      FROM product_variants pv
      LEFT JOIN variant_attribute_map vam ON vam.variant_id = pv.id
      LEFT JOIN variant_options vo ON vo.id = vam.option_id
      LEFT JOIN variant_option_values vov ON vov.id = vam.value_id
      WHERE pv.product_id = ?
      GROUP BY pv.id
      ORDER BY pv.is_default DESC, pv.id
    `,
    [productId],
    connection
  );

  const variants = rows.map((row) => normalizeVariantRow(row, { includeCost }));
  const optionMap = new Map();

  variants.forEach((variant) => {
    variant.options.forEach((option) => {
      if (!optionMap.has(option.optionId)) {
        optionMap.set(option.optionId, {
          id: option.optionId,
          name: option.optionName,
          values: [],
        });
      }

      const group = optionMap.get(option.optionId);
      if (!group.values.some((item) => Number(item.id) === Number(option.valueId))) {
        group.values.push({
          id: option.valueId,
          value: option.value,
        });
      }
    });
  });

  return {
    variants,
    variantOptions: Array.from(optionMap.values()),
  };
}

export async function attachVariantsToProduct(product, { includeCost = false, connection = db } = {}) {
  if (!product?.id) return product;

  try {
    const { variants, variantOptions } = await getProductVariants(product.id, { includeCost, connection });
    const activeVariants = variants.filter(
      (variant) => variant.status === "Active" && variant.visibility !== "Hidden"
    );
    const defaultVariant =
      activeVariants.find((variant) => variant.isDefault || variant.is_default) ||
      activeVariants[0] ||
      variants[0] ||
      null;

    return {
      ...product,
      hasVariants: activeVariants.length > 0,
      has_variants: activeVariants.length > 0,
      variants,
      variantOptions,
      defaultVariant,
    };
  } catch {
    return {
      ...product,
      hasVariants: false,
      has_variants: false,
      variants: [],
      variantOptions: [],
      defaultVariant: null,
    };
  }
}

function resolveVariantCost(rawVariant, existingCost, { allowCostWrite = true } = {}) {
  const input = readPurchaseCostInput(rawVariant);
  if (!input.provided) {
    return existingCost === undefined ? null : existingCost;
  }
  if (!allowCostWrite) {
    const error = new Error("Admin authorization is required to modify purchase cost");
    error.statusCode = 403;
    throw error;
  }
  return parsePurchaseCost(input.raw).value;
}

export async function replaceProductVariants(
  productId,
  variantOptionsPayload = [],
  variantsPayload = [],
  { connection = db, allowCostWrite = true } = {}
) {
  const productIdNumber = Number(productId);
  if (!productIdNumber) {
    throw new Error("Product ID is required for variants");
  }

  const normalizedOptions = variantOptionsPayload
    .map(normalizeOptionPayload)
    .filter((option) => option.name && option.values.length);
  const normalizedVariants = Array.isArray(variantsPayload) ? variantsPayload : [];

  if (!normalizedOptions.length || !normalizedVariants.length) {
    await dbQuery("DELETE FROM product_variants WHERE product_id = ?", [productIdNumber], connection);
    return getProductVariants(productIdNumber, { includeCost: true, connection });
  }

  const optionLookup = new Map();

  for (const option of normalizedOptions) {
    const optionRow = await ensureOption(option.name, connection);
    if (!optionRow) continue;

    const valueLookup = new Map();
    for (const value of option.values) {
      const valueRow = await ensureOptionValue(optionRow.id, value, connection);
      if (valueRow) {
        valueLookup.set(cleanString(value).toLowerCase(), valueRow);
      }
    }

    optionLookup.set(option.name.toLowerCase(), {
      row: optionRow,
      values: valueLookup,
    });
  }

  let defaultAssigned = false;
  const existingVariants = await dbQuery(
    "SELECT id, sku, cost_price FROM product_variants WHERE product_id = ?",
    [productIdNumber],
    connection
  );
  const existingBySku = new Map(
    existingVariants.map((variant) => [cleanString(variant.sku).toLowerCase(), variant])
  );
  const keptVariantIds = [];

  for (const [index, rawVariant] of normalizedVariants.entries()) {
    const rawOptions = Array.isArray(rawVariant.options) ? rawVariant.options : [];
    const sku =
      cleanString(rawVariant.sku) ||
      `LM-${productIdNumber}-VAR-${String(index + 1).padStart(2, "0")}`;
    const isDefault = Boolean(rawVariant.isDefault || rawVariant.is_default || (!defaultAssigned && index === 0));
    const existingVariant = existingBySku.get(sku.toLowerCase());
    const costPrice = resolveVariantCost(rawVariant, existingVariant ? existingVariant.cost_price : null, {
      allowCostWrite,
    });

    const variantValues = [
      cleanString(rawVariant.barcode) || null,
      toMoney(rawVariant.price),
      rawVariant.comparePrice || rawVariant.compare_price ? toMoney(rawVariant.comparePrice ?? rawVariant.compare_price) : null,
      costPrice,
      Math.max(0, Number(rawVariant.stock) || 0),
      rawVariant.weight ? Number(rawVariant.weight) || null : null,
      cleanString(rawVariant.weightUnit || rawVariant.weight_unit) || null,
      rawVariant.dimensions ? JSON.stringify(rawVariant.dimensions) : null,
      rawVariant.specifications ? JSON.stringify(rawVariant.specifications) : null,
      cleanString(rawVariant.image) || null,
      cleanString(rawVariant.status) || "Active",
      cleanString(rawVariant.visibility) || "Visible",
      isDefault,
    ];
    let variantId = existingVariant?.id || null;

    if (variantId) {
      await dbQuery(
        `
          UPDATE product_variants
          SET barcode = ?, price = ?, compare_price = ?, cost_price = ?, stock = ?,
              weight = ?, weight_unit = ?, dimensions = ?, specifications = ?,
              image = ?, status = ?, visibility = ?, is_default = ?
          WHERE id = ?
        `,
        [...variantValues, variantId],
        connection
      );
      await dbQuery("DELETE FROM variant_attribute_map WHERE variant_id = ?", [variantId], connection);
    } else {
      const insertResult = await dbQuery(
        `
          INSERT INTO product_variants
            (product_id, sku, barcode, price, compare_price, cost_price, stock,
             weight, weight_unit, dimensions, specifications, image, status, visibility, is_default)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [productIdNumber, sku, ...variantValues],
        connection
      );
      variantId = insertResult.insertId;
    }

    keptVariantIds.push(Number(variantId));

    if (isDefault) {
      defaultAssigned = true;
    }

    for (const option of rawOptions) {
      const optionName = cleanString(option.optionName || option.name);
      const optionValue = cleanString(option.value);
      const optionMatch = optionLookup.get(optionName.toLowerCase());
      const valueMatch = optionMatch?.values.get(optionValue.toLowerCase());

      if (!optionMatch?.row?.id || !valueMatch?.id) continue;

      await dbQuery(
        `
          INSERT INTO variant_attribute_map (variant_id, option_id, value_id)
          VALUES (?, ?, ?)
          ON DUPLICATE KEY UPDATE value_id = VALUES(value_id)
        `,
        [variantId, optionMatch.row.id, valueMatch.id],
        connection
      );
    }
  }

  if (keptVariantIds.length) {
    await dbQuery(
      `
        DELETE FROM product_variants
        WHERE product_id = ?
          AND id NOT IN (${keptVariantIds.map(() => "?").join(", ")})
      `,
      [productIdNumber, ...keptVariantIds],
      connection
    );
  }

  return getProductVariants(productIdNumber, { includeCost: true, connection });
}

export async function persistProductPurchaseCost(
  productId,
  costValue,
  {
    connection = db,
    productSku = "",
    productPrice = 0,
    productStock = 0,
    allowCostWrite = true,
  } = {}
) {
  const productIdNumber = Number(productId);
  if (!productIdNumber) {
    throw new Error("Product ID is required for purchase cost");
  }
  if (!allowCostWrite) {
    const error = new Error("Admin authorization is required to modify purchase cost");
    error.statusCode = 403;
    throw error;
  }
  const parsed = parsePurchaseCost(costValue);
  const variants = await dbQuery(
    "SELECT id, sku, is_default, cost_price FROM product_variants WHERE product_id = ? ORDER BY is_default DESC, id",
    [productIdNumber],
    connection
  );

  if (variants.length) {
    const target = variants.find((variant) => Number(variant.is_default) === 1) || variants[0];
    await dbQuery("UPDATE product_variants SET cost_price = ? WHERE id = ?", [parsed.value, target.id], connection);
    return parsed.value;
  }

  const skuBase = cleanString(productSku) || `GC-COST-${productIdNumber}`;
  let sku = skuBase;
  let suffix = 1;
  while (true) {
    const clash = await dbQuery("SELECT id FROM product_variants WHERE sku = ? LIMIT 1", [sku], connection);
    if (!clash.length) break;
    suffix += 1;
    sku = `${skuBase}-COST-${suffix}`;
  }

  await dbQuery(
    `
      INSERT INTO product_variants
        (product_id, sku, price, cost_price, stock, status, visibility, is_default)
      VALUES (?, ?, ?, ?, ?, 'Active', 'Hidden', 1)
    `,
    [productIdNumber, sku, toMoney(productPrice), parsed.value, Math.max(0, Number(productStock) || 0)],
    connection
  );
  return parsed.value;
}

export async function findVariantForCart(productId, variantId) {
  if (!variantId) return null;

  const rows = await dbQuery(
    `
      SELECT *
      FROM product_variants
      WHERE id = ?
        AND product_id = ?
      LIMIT 1
    `,
    [variantId, productId]
  );

  return rows[0] ? normalizeVariantRow(rows[0], { includeCost: false }) : null;
}

export async function deductVariantStock(variantId, quantity) {
  const result = await dbQuery(
    `
      UPDATE product_variants
      SET stock = stock - ?
      WHERE id = ?
        AND stock >= ?
    `,
    [quantity, variantId, quantity]
  );

  return Number(result.affectedRows || 0) > 0;
}

export { dbQuery, cleanString, toMoney };
