const SUPPORTED_WEIGHT_UNITS = new Set(["g", "gram", "grams", "kg", "kilogram", "kilograms", "lb", "lbs", "pound", "pounds", "oz", "ounce", "ounces"]);
const SUPPORTED_DIMENSION_UNITS = new Set(["cm", "mm", "m", "in"]);

function clean(value) {
  return String(value ?? "").trim();
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function shippingDataIssues(row) {
  const issues = [];
  const weight = numberOrNull(row.weight);
  const unit = clean(row.weightUnit).toLowerCase();
  if (weight === null) issues.push("missing weight");
  else if (weight <= 0) issues.push("invalid weight");
  if (!unit) issues.push("missing weight unit");
  else if (!SUPPORTED_WEIGHT_UNITS.has(unit)) issues.push("unsupported weight unit");
  const dimensions = row.dimensions;
  if (!dimensions || typeof dimensions !== "object") issues.push("missing dimensions");
  else {
    const dimensionUnit = clean(dimensions.unit).toLowerCase();
    if (!dimensionUnit) issues.push("missing dimension unit");
    else if (!SUPPORTED_DIMENSION_UNITS.has(dimensionUnit)) issues.push("unsupported dimension unit");
    for (const side of ["length", "width", "breadth", "height"]) {
      if (!Object.prototype.hasOwnProperty.call(dimensions, side)) continue;
      const value = numberOrNull(dimensions[side]);
      if (value === null || value <= 0) issues.push(`invalid ${side}`);
    }
  }
  return issues;
}

function csvCell(value) {
  const text = String(value ?? "");
  const safe = /^[\s\r\n\t]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function productSerialNumber(productId) {
  const id = Number(productId);
  return Number.isInteger(id) && id > 0 ? `PRD-${id}` : "";
}

export function buildAuditRows(products = [], variants = []) {
  const rows = [];
  for (const product of products) {
    let dimensions = product.dimensions;
    if (typeof dimensions === "string") {
      try { dimensions = JSON.parse(dimensions); } catch { dimensions = null; }
    }
    const issues = shippingDataIssues({ ...product, dimensions });
    if (!issues.length) continue;
    rows.push({
      recordType: "product",
      productId: product.id,
      variantId: "",
      serialNumber: productSerialNumber(product.id),
      sku: product.sku || "",
      barcode: product.barcode || "",
      productName: product.name || "",
      brand: product.brand || "",
      category: product.category || "",
      weight: product.weight ?? "",
      weightUnit: product.weightUnit || "",
      dimensions,
      issues,
    });
  }
  for (const variant of variants) {
    const weight = numberOrNull(variant.weight);
    if (weight !== null && weight > 0) continue;
    rows.push({
      recordType: "variant",
      productId: variant.product_id,
      variantId: variant.id,
      serialNumber: productSerialNumber(variant.product_id),
      sku: variant.sku || "",
      barcode: variant.barcode || "",
      productName: variant.productName || "",
      brand: variant.brand || "",
      category: variant.category || "",
      weight: variant.weight ?? "",
      weightUnit: variant.weightUnit || "",
      dimensions: variant.dimensions,
      issues: [`variant ${variant.id} missing weight`],
    });
  }
  return rows;
}

export function filterAuditRows(rows, { q = "", issue = "" } = {}) {
  const query = clean(q).toLowerCase();
  const reason = clean(issue).toLowerCase();
  return rows.filter((row) => {
    const haystack = [row.productId, row.variantId, row.serialNumber, row.sku, row.barcode, row.productName, row.brand, row.category].join(" ").toLowerCase();
    const reasons = row.issues.join(" ").toLowerCase();
    return (!query || haystack.includes(query)) && (!reason || reasons.includes(reason));
  });
}

export function auditCsv(rows) {
  const header = ["recordType", "productId", "variantId", "serialNumber", "sku", "barcode", "productName", "brand", "category", "weight", "weightUnit", "dimensions", "issue"];
  const lines = [header.join(",")];
  for (const row of rows) {
    const issues = row.issues || shippingDataIssues(row);
    if (!issues.length) continue;
    lines.push([
      row.recordType,
      row.productId,
      row.variantId,
      productSerialNumber(row.productId),
      row.sku,
      row.barcode,
      row.productName,
      row.brand,
      row.category,
      row.weight,
      row.weightUnit,
      JSON.stringify(row.dimensions ?? ""),
      issues.join("; "),
    ].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}
