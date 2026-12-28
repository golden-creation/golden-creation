import crypto from "node:crypto";
import { configuredJwtSecret } from "../config/runtime-safety.js";
import { beginTransaction, commit, connectionQuery, getConnection, rollback } from "./commerce.service.js";

function previewSecret() {
  return process.env.IMPORT_PREVIEW_SECRET || configuredJwtSecret(process.env, "JWT_SECRET");
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function importConflict(expected, actual) {
  const sku = expected.sku || "unknown";
  const fresh = "Generate a fresh preview.";
  if (expected.create && actual.productId) {
    return `Row ${expected.row} SKU ${sku}: this SKU was created after the preview. ${fresh}`;
  }
  if (!expected.create && !actual.productId) {
    return `Row ${expected.row} SKU ${sku}: this product changed after the preview. ${fresh}`;
  }
  if (expected.revision && actual.revision && String(expected.revision) !== String(actual.revision)) {
    return `Row ${expected.row} SKU ${sku}: this product was saved again after the preview. ${fresh}`;
  }
  if (expected.price !== null && Number(actual.price) !== Number(expected.price)) {
    return `Row ${expected.row} SKU ${sku}: price changed from ${expected.price} to ${actual.price} after the preview. ${fresh}`;
  }
  if (expected.stock !== null && Number(actual.stock) !== Number(expected.stock)) {
    return `Row ${expected.row} SKU ${sku}: stock changed from ${expected.stock} to ${actual.stock} after the preview. ${fresh}`;
  }
  if (expected.shopStock !== null && Number(actual.shopStock) !== Number(expected.shopStock)) {
    return `Row ${expected.row} SKU ${sku}: shop stock changed from ${expected.shopStock} to ${actual.shopStock} after the preview. ${fresh}`;
  }
  return "";
}

export function signImportPreview(rows, context = {}) {
  const payload = {
    v: 1,
    exp: Date.now() + 30 * 60 * 1000,
    adminId: Number(context.adminId) || null,
    importType: context.importType || "",
    rows: rows.map((row) => ({
      row: row.row,
      sku: row.sku || "",
      productId: row.productId || null,
      create: Boolean(row.create),
      revision: row.revision || null,
      price: numberOrNull(row.price),
      stock: numberOrNull(row.stock),
      shopStock: numberOrNull(row.shopStock),
      nextPrice: numberOrNull(row.nextPrice),
      nextStock: numberOrNull(row.nextStock),
      nextShopStock: numberOrNull(row.nextShopStock),
    })),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", previewSecret()).update(body).digest("base64url");
  return `${body}.${signature}`;
}

export function readImportPreview(token) {
  const [body, signature] = String(token || "").split(".");
  if (!body || !signature) {
    const error = new Error("This preview is stale. Generate a fresh preview.");
    error.statusCode = 409;
    throw error;
  }
  const expected = crypto.createHmac("sha256", previewSecret()).update(body).digest("base64url");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    const error = new Error("This preview is stale. Generate a fresh preview.");
    error.statusCode = 409;
    throw error;
  }
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (!payload?.exp || payload.exp < Date.now()) {
    const error = new Error("This preview is stale. Generate a fresh preview.");
    error.statusCode = 409;
    throw error;
  }
  return payload;
}

export function expectedPreviewRow(token, { row, productId, sku, adminId, importType, nextPrice = null, nextStock = null, nextShopStock = null }) {
  const preview = readImportPreview(token);
  if (!preview.adminId || Number(preview.adminId) !== Number(adminId) || preview.importType !== importType) {
    return { error: `Row ${row} SKU ${sku || "unknown"}: this preview belongs to a different import. Generate a fresh preview.` };
  }
  const match = preview.rows.find((item) => item.row === row && (item.productId || null) === (productId || null) && item.sku === (sku || ""));
  if (!match) {
    return { error: `Row ${row} SKU ${sku || "unknown"}: this preview does not include the row. Generate a fresh preview.` };
  }
  if (numberOrNull(match.nextPrice) !== numberOrNull(nextPrice) || numberOrNull(match.nextStock) !== numberOrNull(nextStock) || numberOrNull(match.nextShopStock) !== numberOrNull(nextShopStock)) {
    return { error: `Row ${row} SKU ${sku || "unknown"}: the spreadsheet changed after the preview. Generate a fresh preview.` };
  }
  return { expected: match };
}

export async function writeGuardedImportRow({ expected, actualQuery, write }) {
  const connection = await getConnection();
  try {
    await beginTransaction(connection);
    const actual = await actualQuery(connection);
    const conflict = importConflict(expected, actual);
    if (conflict) {
      await rollback(connection);
      return { ok: false, message: conflict };
    }
    const result = await write(connection, actual);
    await commit(connection);
    return { ok: true, result };
  } catch (error) {
    await rollback(connection);
    throw error;
  } finally {
    if (expected?.create && expected.sku) {
      await connectionQuery(connection, "SELECT RELEASE_LOCK(?)", [`gc-import-sku-${String(expected.sku).toLowerCase()}`]).catch(() => {});
    }
    connection.release();
  }
}

export async function lockProductImportState(connection, { productId, sku, create }) {
  if (create) {
    await connectionQuery(connection, "SELECT GET_LOCK(?, 5) AS locked", [`gc-import-sku-${String(sku || "").toLowerCase()}`]);
    const rows = await connectionQuery(connection, "SELECT id, price, stock_quantity, updated_at FROM products WHERE sku = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE", [sku]);
    return { productId: rows[0]?.id || null, price: rows[0]?.price ?? null, stock: rows[0]?.stock_quantity ?? null, shopStock: null, revision: rows[0]?.updated_at ? String(rows[0].updated_at) : null };
  }
  const rows = await connectionQuery(connection, "SELECT id, price, stock_quantity, updated_at FROM products WHERE id = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE", [productId]);
  const shop = await connectionQuery(connection, "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop' LIMIT 1 FOR UPDATE", [productId]);
  return {
    productId: rows[0]?.id || null,
    price: rows[0]?.price ?? null,
    stock: rows[0]?.stock_quantity ?? null,
    shopStock: shop[0] ? Number(shop[0].stock_on_hand) : 0,
    revision: rows[0]?.updated_at ? String(rows[0].updated_at) : null,
  };
}
