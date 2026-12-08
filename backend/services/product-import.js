function cleanString(value) {
  if (value && typeof value === "object") {
    if (value.hyperlink) return cleanString(value.hyperlink);
    if (value.text) return cleanString(value.text);
    if (value.result !== undefined) return cleanString(value.result);
    if (Array.isArray(value.richText)) {
      return value.richText.map((item) => cleanString(item.text)).join("").trim();
    }
  }

  return String(value || "").trim();
}

function normalizeImportKey(value) {
  return cleanString(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function importValue(row, keys, fallbackValue = "") {
  const normalizedRow = Object.entries(row || {}).reduce((lookup, [key, value]) => {
    lookup[normalizeImportKey(key)] = value;
    return lookup;
  }, {});

  for (const key of keys) {
    const value = normalizedRow[normalizeImportKey(key)];
    if (value !== undefined && value !== null && cleanString(value) !== "") {
      return cleanString(value);
    }
  }

  return fallbackValue;
}

export function hasImportValue(row, keys) {
  return keys.some((key) => importValue(row, [key], "") !== "");
}

export function stockCell(row, keys) {
  const normalizedRow = Object.entries(row || {}).reduce((lookup, [key, value]) => {
    lookup[normalizeImportKey(key)] = value;
    return lookup;
  }, {});
  let seen = false;
  let raw = "";
  for (const key of keys) {
    const normalized = normalizeImportKey(key);
    if (!Object.prototype.hasOwnProperty.call(normalizedRow, normalized)) continue;
    seen = true;
    raw = normalizedRow[normalized];
    if (cleanString(raw) !== "") break;
  }
  if (!seen) return { present: false, blank: false };
  const text = cleanString(raw).replace(/^'/, "").replace(/[₹,]/g, "").trim();
  if (text === "") return { present: true, blank: true };
  if (!/^[+-]?(?:\d+\.\d+|\d+)$/.test(text)) {
    return { present: true, blank: false, error: "is not a valid quantity" };
  }
  const value = Number(text);
  if (value < 0) return { present: true, blank: false, error: "cannot be negative" };
  return { present: true, blank: false, value };
}

export function summarizeStockColumn(rows, keys, label) {
  const cells = rows.map((row) => stockCell(row, keys));
  const invalid = cells.find((cell) => cell.error);
  if (invalid) return { error: `${label} ${invalid.error}` };
  const values = cells.filter((cell) => cell.value !== undefined).map((cell) => cell.value);
  return {
    present: cells.some((cell) => cell.present),
    blank: cells.some((cell) => cell.blank) && values.length === 0,
    value: values.length ? values.reduce((total, value) => total + value, 0) : null,
  };
}


export function strictImportId(value) {
  const text = cleanString(value);
  return /^\d+$/.test(text) ? Number(text) : 0;
}

export function splitCategoryPath(value) {
  return cleanString(value)
    .split(/\s*(?:>|→|›|»|\/)\s*/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

const CATEGORY_ID_KEYS = ["Category ID", "category_id", "Category Id"];
const PARENT_CATEGORY_KEYS = ["Parent Category", "parent_category", "Parent Category Name"];
const SUBCATEGORY_KEYS = ["Subcategory", "Sub Category", "subcategory", "Child Category"];
const CATEGORY_PATH_KEYS = ["Product Category", "category", "category_name", "Category", "Category Path"];
const BRAND_KEYS = ["Brand", "Brand Name", "brand_name", "brand"];
const VENDOR_KEYS = ["Vendor", "vendor"];
const BUSY_STOCK_KEYS = [
  "Busy Stock",
  "busy_stock",
  "busyStock",
  "Website Stock",
  "website_stock",
  "websiteStock",
  "Variant Inventory Qty",
  "variant_stock",
  "stock_quantity",
  "stock",
  "Stock",
];
const WAREHOUSE_STOCK_KEYS = ["Warehouse Stock", "warehouse_stock", "warehouseStock"];
const SHOP_STOCK_KEYS = ["Shop Stock", "Store Stock", "shop_stock", "store_stock", "shopStock", "storeStock"];

export function negativeStockMessage(row) {
  const columns = [
    ["Busy Stock", BUSY_STOCK_KEYS],
    ["Warehouse Stock", WAREHOUSE_STOCK_KEYS],
    ["Shop Stock", SHOP_STOCK_KEYS],
    ["Stock", ["Stock"]],
  ];
  for (const [label, keys] of columns) {
    const cell = stockCell(row, keys);
    if (cell.error) return `${label} ${cell.error}`;
  }
  return "";
}
const PRODUCT_MATCH_COLUMNS = "id, sku, name, price, category_id, brand_id, image, description";

function categorySegments(row) {
  const parentName = importValue(row, PARENT_CATEGORY_KEYS);
  const childName = importValue(row, SUBCATEGORY_KEYS);
  const pathText = importValue(row, CATEGORY_PATH_KEYS);

  if (parentName && childName) {
    return [...splitCategoryPath(parentName), ...splitCategoryPath(childName)];
  }
  if (parentName && pathText) {
    return [...splitCategoryPath(parentName), ...splitCategoryPath(pathText)];
  }
  if (pathText) return splitCategoryPath(pathText);
  if (parentName) return splitCategoryPath(parentName);
  if (childName) return splitCategoryPath(childName);
  return [];
}

async function queryRows(query, sql, params) {
  const rows = await query(sql, params);
  return Array.isArray(rows) ? rows : [];
}

async function queryVariantRows(query, sql, params) {
  try {
    return await queryRows(query, sql, params);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return [];
    throw error;
  }
}

export async function resolveImportCategory(query, row) {
  const requestedId = strictImportId(importValue(row, CATEGORY_ID_KEYS));
  const segments = categorySegments(row);

  if (!requestedId && !segments.length) {
    return { blank: true, id: null, path: [] };
  }

  if (requestedId) {
    const rows = await queryRows(
      query,
      "SELECT id, name, parent_id FROM categories WHERE id = ? LIMIT 2",
      [requestedId]
    );
    if (!rows.length) return { error: `category ID ${requestedId} was not found` };
    return { id: rows[0].id, name: rows[0].name, path: [rows[0].name], matchedBy: "id" };
  }

  let parentId = null;
  const matched = [];

  for (const name of segments) {
    const rows = await queryRows(
      query,
      `SELECT id, name, parent_id
       FROM categories
       WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
         AND parent_id <=> ?
       ORDER BY id`,
      [name, parentId]
    );

    if (rows.length > 1) {
      return { error: `category "${segments.join(" > ")}" is ambiguous at "${name}"` };
    }

    if (rows.length === 1) {
      matched.push(rows[0]);
      parentId = rows[0].id;
      continue;
    }

    if (segments.length === 1) {
      const anyName = await queryRows(
        query,
        `SELECT id, name, parent_id
         FROM categories
         WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
         ORDER BY id`,
        [name]
      );
      if (anyName.length === 1) {
        return { id: anyName[0].id, name: anyName[0].name, path: [anyName[0].name], matchedBy: "name" };
      }
      if (anyName.length > 1) {
        return { error: `category "${name}" matches more than one category; include the full parent path` };
      }
    }

    return { error: `category "${segments.join(" > ")}" was not found` };
  }

  const last = matched[matched.length - 1];
  return {
    id: last.id,
    name: last.name,
    path: matched.map((item) => item.name),
    matchedBy: "path",
  };
}

export function brandSourceFromRow(row) {
  const brandName = importValue(row, BRAND_KEYS);
  if (brandName) return { name: brandName, fromVendor: false };
  const vendor = importValue(row, VENDOR_KEYS);
  if (vendor) return { name: vendor, fromVendor: true };
  return { name: "", fromVendor: false };
}

export async function resolveImportBrand(query, row) {
  const source = brandSourceFromRow(row);
  if (!source.name) return { blank: true, id: null };

  const rows = await queryRows(
    query,
    `SELECT id, name
     FROM brands
     WHERE deleted_at IS NULL
       AND LOWER(TRIM(name)) = LOWER(TRIM(?))
     ORDER BY id`,
    [source.name]
  );

  if (rows.length > 1) return { error: `brand "${source.name}" matches more than one brand` };
  if (!rows.length) return { error: `brand "${source.name}" was not found` };
  return { id: rows[0].id, name: rows[0].name, fromVendor: source.fromVendor };
}

function uniqueSkus(sku, variantSkus) {
  return [...new Set([sku, ...(variantSkus || [])].map((item) => cleanString(item)).filter(Boolean))];
}

function placeholders(values) {
  return values.map(() => "?").join(", ");
}

export async function resolveImportProduct(query, { productId = 0, sku = "", variantSkus = [], serial = "", name = "" } = {}) {
  const skus = uniqueSkus(sku, variantSkus);
  const serials = uniqueSkus(serial, []);
  let serialProductId = 0;

  const prdSerial = serials.find((value) => /^PRD-\d+$/i.test(value));
  const prdId = prdSerial ? Number(prdSerial.slice(4)) : 0;

  if (serials.length) {
    const productSerials = await queryRows(
      query,
      `SELECT id, barcode FROM products WHERE barcode IN (${placeholders(serials)}) ORDER BY id`,
      serials
    );
    const variantSerials = await queryVariantRows(
      query,
      `SELECT product_id, barcode FROM product_variants WHERE barcode IN (${placeholders(serials)}) ORDER BY id`,
      serials
    );
    const ids = [...new Set([
      ...productSerials.map((row) => Number(row.id)),
      ...variantSerials.map((row) => Number(row.product_id)),
    ])];
    if (ids.length > 1) {
      return { error: `serial number matches more than one product (${ids.join(", ")})` };
    }
    if (prdId && ids.length && !ids.includes(prdId)) {
      return { error: `serial number ${cleanString(serial)} is PRD-${prdId}, which is not the same product as barcode match ${ids.join(", ")}` };
    }
    if (!ids.length && !prdId) return { error: `serial number ${cleanString(serial)} was not found` };
    serialProductId = ids[0] || prdId;
  } else if (prdId) {
    serialProductId = prdId;
  }

  if (productId && serialProductId && productId !== serialProductId) {
    return { error: `serial number ${cleanString(serial)} belongs to product ${serialProductId}, not product ${productId}` };
  }

  if (productId) {
    const rows = await queryRows(
      query,
      `SELECT ${PRODUCT_MATCH_COLUMNS} FROM products WHERE id = ? LIMIT 1`,
      [productId]
    );
    if (!rows[0]) return { error: `product ID ${productId} was not found` };

    if (skus.length) {
      const otherProducts = await queryRows(
        query,
        `SELECT id, sku FROM products WHERE sku IN (${placeholders(skus)}) AND id <> ?`,
        [...skus, productId]
      );
      if (otherProducts.length) {
        return { error: `SKU ${otherProducts[0].sku} already belongs to product ${otherProducts[0].id}` };
      }

      const otherVariants = await queryVariantRows(
        query,
        `SELECT product_id, sku FROM product_variants WHERE sku IN (${placeholders(skus)}) AND product_id <> ?`,
        [...skus, productId]
      );
      if (otherVariants.length) {
        return { error: `variant SKU ${otherVariants[0].sku} already belongs to product ${otherVariants[0].product_id}` };
      }
    }

    return { product: rows[0], matchedBy: "id" };
  }

  if (skus.length) {
    const productRows = await queryRows(
      query,
      `SELECT ${PRODUCT_MATCH_COLUMNS} FROM products WHERE sku IN (${placeholders(skus)}) ORDER BY id`,
      skus
    );
    const variantRows = await queryVariantRows(
      query,
      `SELECT product_id, sku FROM product_variants WHERE sku IN (${placeholders(skus)}) ORDER BY id`,
      skus
    );
    const ids = [...new Set([...productRows.map((row) => row.id), ...variantRows.map((row) => row.product_id)])];

    if (ids.length > 1) {
      return { error: `SKU matches more than one product (${ids.join(", ")})` };
    }

    if (serialProductId && ids.length === 1 && ids[0] !== serialProductId) {
      return { error: `serial number ${cleanString(serial)} belongs to product ${serialProductId}, not product ${ids[0]}` };
    }

    if (productRows.length === 1) {
      return { product: productRows[0], matchedBy: "sku" };
    }

    if (ids.length === 1) {
      const rows = await queryRows(
        query,
        `SELECT ${PRODUCT_MATCH_COLUMNS} FROM products WHERE id = ? LIMIT 1`,
        [ids[0]]
      );
      if (!rows[0]) return { error: `variant SKU matches missing product ${ids[0]}` };
      return { product: rows[0], matchedBy: "variant_sku" };
    }
  }

  if (serialProductId) {
    const rows = await queryRows(
      query,
      `SELECT ${PRODUCT_MATCH_COLUMNS} FROM products WHERE id = ? LIMIT 1`,
      [serialProductId]
    );
    if (!rows[0]) return { error: `serial number matches missing product ${serialProductId}` };
    return { product: rows[0], matchedBy: "serial" };
  }

  if (cleanString(name)) {
    const named = await queryRows(
      query,
      `SELECT id, sku, name
       FROM products
       WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
       ORDER BY id
       LIMIT 3`,
      [name]
    );
    if (named.length) {
      return {
        error: `product name "${cleanString(name)}" already exists on product ${named.map((row) => row.id).join(", ")}; provide the product ID or SKU to update it`,
      };
    }
  }

  return { product: null, create: true };
}

export function stockColumnsFromRows(rows) {
  const wrapped = rows.map((row) => ({ row }));
  const present = (keys) => wrapped.some(({ row }) => hasImportValue(row, keys));
  return {
    busy: present(BUSY_STOCK_KEYS),
    warehouse: present(WAREHOUSE_STOCK_KEYS),
    shop: present(SHOP_STOCK_KEYS),
  };
}

const WEIGHT_KEYS = ["Variant Grams", "weight", "Weight", "Product Weight (g)"];
const WEIGHT_UNIT_KEYS = ["Variant Weight Unit", "weight_unit", "Weight Unit"];
const LENGTH_KEYS = ["LENGTH (product.metafields.custom.length)", "Length", "Product Length", "Product Length (cm)", "length"];
const BREADTH_KEYS = ["WIDTH (product.metafields.custom.width)", "Breadth", "Width", "Product Breadth", "Product Width", "Product Width (cm)", "breadth", "width"];
const HEIGHT_KEYS = ["HEIGHT (product.metafields.custom.height)", "Height", "Product Height", "Product Height (cm)", "height"];
const DIMENSION_UNIT_KEYS = ["Dimension Unit", "Size Unit", "dimension_unit", "dimensions_unit"];
const WEIGHT_UNITS = new Set(["g", "gram", "grams", "kg", "kilogram", "kilograms", "lb", "lbs", "pound", "pounds", "oz", "ounce", "ounces"]);
const DIMENSION_UNITS = new Set(["mm", "cm", "in", "m"]);

function measurement(row, keys, label) {
  if (!hasImportValue(row, keys)) return { present: false };
  const text = importValue(row, keys, "").replace(/^'/, "");
  if (!/^\d+(\.\d+)?$/.test(text)) return { present: true, error: `${label} must be a positive number` };
  const value = Number(text);
  if (!(value > 0)) return { present: true, error: `${label} must be greater than 0` };
  return { present: true, value };
}

function storedDimensions(existing) {
  const raw = existing?.dimensions;
  if (!raw) return {};
  if (typeof raw === "object") return { ...raw };
  try { return { ...JSON.parse(raw) }; } catch { return {}; }
}

export function planShippingUpdate(row, existing = {}) {
  const problems = [];
  const weight = measurement(row, WEIGHT_KEYS, "weight");
  const length = measurement(row, LENGTH_KEYS, "length");
  const breadth = measurement(row, BREADTH_KEYS, "breadth");
  const height = measurement(row, HEIGHT_KEYS, "height");
  if (weight.error) problems.push(weight.error);
  if (length.error) problems.push(length.error);
  if (breadth.error) problems.push(breadth.error);
  if (height.error) problems.push(height.error);
  const gramsColumn = hasImportValue(row, ["Product Weight (g)"]);
  const explicitWeightUnit = hasImportValue(row, WEIGHT_UNIT_KEYS);
  let hasUnit = explicitWeightUnit || gramsColumn;
  let weightUnit = explicitWeightUnit ? importValue(row, WEIGHT_UNIT_KEYS, "").toLowerCase() : (gramsColumn ? "g" : "");
  if (gramsColumn && explicitWeightUnit && weightUnit !== "g") problems.push("weight unit does not match grams column");
  if (hasUnit && !WEIGHT_UNITS.has(weightUnit)) problems.push("unsupported weight unit");
  const centimetreColumn = hasImportValue(row, ["Product Length (cm)", "Product Width (cm)", "Product Height (cm)"]);
  const explicitDimensionUnit = hasImportValue(row, DIMENSION_UNIT_KEYS);
  let hasDimensionUnit = explicitDimensionUnit || centimetreColumn;
  let dimensionUnit = explicitDimensionUnit ? importValue(row, DIMENSION_UNIT_KEYS, "").toLowerCase() : (centimetreColumn ? "cm" : "");
  if (centimetreColumn && explicitDimensionUnit && dimensionUnit !== "cm") problems.push("dimension unit does not match centimetre columns");
  if (hasDimensionUnit && !DIMENSION_UNITS.has(dimensionUnit)) problems.push("unsupported dimension unit");
  const hasDimensions = length.present || breadth.present || height.present || hasDimensionUnit;
  const dimensions = storedDimensions(existing);
  if (length.present && !length.error) dimensions.length = length.value;
  if (breadth.present && !breadth.error) dimensions.breadth = breadth.value;
  if (height.present && !height.error) dimensions.height = height.value;
  if (hasDimensionUnit && DIMENSION_UNITS.has(dimensionUnit)) dimensions.unit = dimensionUnit;
  if (hasDimensions && !dimensions.unit && !problems.length) problems.push("dimension unit is required");
  return {
    problems,
    hasWeight: weight.present && !weight.error,
    weight: weight.value ?? null,
    hasUnit: hasUnit && WEIGHT_UNITS.has(weightUnit),
    weightUnit,
    hasDimensions: hasDimensions && !problems.length,
    dimensions: hasDimensions && !problems.length ? dimensions : null,
  };
}

export function duplicateSkuInGroup(skus) {
  const seen = new Set();
  for (const sku of skus.map((item) => cleanString(item)).filter(Boolean)) {
    const key = sku.toLowerCase();
    if (seen.has(key)) return sku;
    seen.add(key);
  }
  return "";
}
