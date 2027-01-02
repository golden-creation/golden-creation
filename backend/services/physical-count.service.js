import crypto from "node:crypto";
import { connectionQuery, getConnection } from "./commerce.service.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import {
  headerCells,
  integerCompatibleQuantity,
  mapCountWorksheetRows,
  suggestCountColumnMapping,
} from "./inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "./inventory-spreadsheet-reader.js";
import { loadProductInventoryUom, loadUnitConfigContext, uomFromUnitConfigContext } from "./inventory-unit-config.js";
import { detectInventorySchema, refuseHistoricalInventoryWrite, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { catalogIdentityKey, loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import {
  approveHistoricalCountSession,
  historicalSchemaUsesPersistence,
  historicalStatusToSession,
  loadHistoricalWorkflowSession,
  rejectHistoricalCountSession,
  startCountReview,
} from "./physical-count-workflow.service.js";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function token() {
  return crypto.randomBytes(24).toString("hex");
}

function sessionRef() {
  return `CNT-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function isolatedOperationalApplicationEnabled(env = process.env) {
  const isolated = ["1", "true", "yes", "on"].includes(String(env.GC_ISOLATED_TEST || "").trim().toLowerCase());
  const database = String(env.DB_NAME || "").trim();
  return isolated && (database === "gc_ci" || database.endsWith("_itest"));
}

export function canApproveCounts(admin) {
  const role = String(admin?.role || "").trim().toLowerCase();
  if (role === "super admin" || role === "technical developer") return true;
  const permissions = Array.isArray(admin?.permissions)
    ? admin.permissions
    : String(admin?.permissions || "").split(",").map((item) => item.trim()).filter(Boolean);
  try {
    const parsed = typeof admin?.permissions === "string" && admin.permissions.trim().startsWith("[")
      ? JSON.parse(admin.permissions)
      : permissions;
    return Array.isArray(parsed) && parsed.includes("inventory_approve");
  } catch {
    return permissions.includes("inventory_approve");
  }
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_count_sessions LIMIT 0");
    await query("SELECT id FROM inventory_count_lines LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function requireSchema(query) {
  if (!(await schemaReady(query))) {
    throw httpError("Physical count schema is not installed on this isolated database", 503);
  }
}

async function tableExists(query, table) {
  const rows = await query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [table]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

async function historicalCountStagingReady(query) {
  return (await tableExists(query, "inventory_sheet_count_staging"))
    && (await tableExists(query, "inventory_sheet_sync_history"));
}

function historicalSessionFromHistory(row) {
  const payload = typeof row.error_json === "string" ? JSON.parse(row.error_json || "{}") : (row.error_json || {});
  return {
    id: row.id,
    session_ref: row.sync_ref,
    bucket: payload.bucket || (row.worksheet_key === "warehouse_physical" ? "warehouse" : "shop"),
    source: "historical_sheet_staging",
    status: historicalStatusToSession(row.status),
    counted_at: row.created_at,
    counted_by: row.actor_id,
    notes: payload.notes || null,
    synthetic_fixture: 0,
    historical: true,
    operationalApplication: "disabled",
  };
}

async function loadHistoricalCountSession(query, sessionId) {
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key IN ('shop_physical', 'warehouse_physical') LIMIT 1",
    [sessionId]
  );
  if (!rows[0] || !["count_draft", "count_submitted", "count_under_review", "count_approved", "count_rejected", "count_claim"].includes(rows[0].status)) return null;
  const staging = await query(
    "SELECT * FROM inventory_sheet_count_staging WHERE staging_ref = ? ORDER BY id",
    [rows[0].sync_ref]
  );
  return {
    session: historicalSessionFromHistory(rows[0]),
    lines: staging.map((line) => ({
      id: line.id,
      session_id: rows[0].id,
      item_code: line.item_code,
      proposed_qty: line.counted_qty,
      counted: line.counted_qty === null || line.counted_qty === undefined ? 0 : 1,
      inventory_uom: line.inventory_uom,
      verification_status: line.status,
      operational_application: "not_applicable",
    })),
    audit: [],
    historical: true,
    operationalStockChanged: false,
  };
}

async function saveHistoricalCountDraft(query, payload, admin) {
  if (!(await historicalCountStagingReady(query))) {
    throw httpError("Historical physical counts stay read-only; missing counts remain Not Counted", 409);
  }
  const bucket = normalizeBucket(payload.bucket);
  const worksheetKey = bucket === "warehouse" ? "warehouse_physical" : "shop_physical";
  const quarantine = await loadOperationalQuarantine(query);
  const countedAt = payload.countedAt || new Date();
  let sessionId = payload.sessionId ? Number(payload.sessionId) : null;
  let stagingRef = sessionRef();
  if (sessionId) {
    const existing = await loadHistoricalCountSession(query, sessionId);
    if (!existing || existing.session.status !== "draft") throw httpError("Only draft sessions can be edited", 409);
    stagingRef = existing.session.session_ref;
    await query("DELETE FROM inventory_sheet_count_staging WHERE staging_ref = ?", [stagingRef]);
    const draftUpdate = await query(
      "UPDATE inventory_sheet_sync_history SET actor_id = ?, error_json = ? WHERE id = ? AND status = 'count_draft'",
      [admin?.id || null, JSON.stringify({ bucket, notes: payload.notes || null, countedAt, operationalStockChanged: false }), sessionId]
    );
    if (Number(draftUpdate?.affectedRows || 0) !== 1) {
      throw httpError("Count session status changed during draft save", 409);
    }
  } else {
    const insert = await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, ?, ?, 0, 0, 0, 0, 'count_draft', 1, ?, ?)`,
      [
        stagingRef,
        "historical-count-staging",
        worksheetKey,
        admin?.id || null,
        JSON.stringify({ bucket, notes: payload.notes || null, countedAt, operationalStockChanged: false }),
      ]
    );
    sessionId = insert.insertId;
  }
  let accepted = 0;
  for (const line of payload.lines || []) {
    const proposed = parseProposedQty(line.proposedQty);
    if (!proposed.counted) continue;
    const itemCode = preserveItemCode(line.itemCode);
    if ((quarantine.genuineDuplicateSkus || []).includes(itemCode.trim())) {
      throw httpError(`Quarantined identity ${itemCode} cannot participate in operational stock synchronization`, 409);
    }
    const catalogIdentity = line.productId
      ? catalogIdentityKey({ itemCode, productId: line.productId, variantId: line.variantId || null })
      : itemCode;
    await query(
      `INSERT INTO inventory_sheet_count_staging
        (staging_ref, bucket, item_code, counted_qty, inventory_uom, row_hash, status, actor_id)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`,
      [
        stagingRef,
        bucket,
        catalogIdentity.slice(0, 120),
        proposed.qty,
        String(line.uom || "").trim() || null,
        sha256(`${stagingRef}|${catalogIdentity}|${proposed.qty}`),
        admin?.id || null,
      ]
    );
    if (proposed.counted) accepted += 1;
  }
  await query(
    "UPDATE inventory_sheet_sync_history SET row_count = ?, accepted_count = ? WHERE id = ?",
    [accepted, accepted, sessionId]
  );
  return loadHistoricalCountSession(query, sessionId);
}

async function submitHistoricalCountSession(query, sessionId, admin) {
  if (!(await historicalCountStagingReady(query))) {
    throw httpError("Historical physical counts stay read-only", 409);
  }
  const detail = await loadHistoricalCountSession(query, sessionId);
  if (!detail) throw httpError("Count session was not found", 404);
  if (detail.session.status !== "draft") throw httpError("Only draft or conflict sessions can be submitted", 409);
  const counted = detail.lines.filter((line) => Number(line.counted) === 1);
  if (!counted.length) throw httpError("Submit at least one explicit count, including zero", 422);
  const quarantine = await loadOperationalQuarantine(query);
  for (const line of counted) {
    const sku = String(line.item_code || "").split(":").pop();
    if ((quarantine.quarantinedSkus || []).includes(sku) || (quarantine.genuineDuplicateSkus || []).includes(sku)) {
      throw httpError(`Quarantined identity ${line.item_code} cannot be submitted`, 409);
    }
    if (!line.inventory_uom) throw httpError("Inventory UOM is required before submission", 422);
    if (Number(line.proposed_qty) < 0) throw httpError("Negative physical counts are not allowed", 422);
  }
  const historyRows = await query("SELECT error_json FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1", [sessionId]);
  const historyPayload = typeof historyRows[0]?.error_json === "string"
    ? JSON.parse(historyRows[0].error_json || "{}")
    : (historyRows[0]?.error_json || {});
  historyPayload.audit = [...(historyPayload.audit || []), { action: "submit", actorId: admin?.id || null, at: new Date().toISOString() }];
  historyPayload.submittedBy = admin?.id || null;
  historyPayload.submittedAt = new Date().toISOString();
  const submittedUpdate = await query(
    "UPDATE inventory_sheet_sync_history SET status = 'count_submitted', actor_id = ?, error_json = ? WHERE id = ? AND status = 'count_draft'",
    [admin?.id || null, JSON.stringify(historyPayload), sessionId]
  );
  if (Number(submittedUpdate?.affectedRows || 0) !== 1) {
    throw httpError("Count session status changed during submission", 409);
  }
  await query(
    "UPDATE inventory_sheet_count_staging SET status = 'submitted' WHERE staging_ref = ?",
    [detail.session.session_ref]
  );
  const submitted = await loadHistoricalCountSession(query, sessionId);
  return { ...submitted, operationalStockChanged: false, websiteStockChanged: false, busyPosted: false };
}

async function columnExists(query, table, column) {
  const rows = await query(
    "SELECT 1 AS present FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? LIMIT 1",
    [table, column]
  );
  return Boolean(rows[0]);
}

async function loadCatalogIndex(query) {
  const productBarcode = await columnExists(query, "products", "barcode");
  const products = await query(
    `SELECT id, sku, ${productBarcode ? "barcode" : "NULL AS barcode"}, name FROM products WHERE deleted_at IS NULL`
  );
  let variants = [];
  try {
    const variantBarcode = await columnExists(query, "product_variants", "barcode");
    variants = await query(`SELECT id, product_id, sku, ${variantBarcode ? "barcode" : "NULL AS barcode"} FROM product_variants`);
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  const skuIndex = new Map();
  const add = (code, target) => {
    const key = preserveItemCode(code).trim();
    if (!key) return;
    const current = skuIndex.get(key) || [];
    current.push(target);
    skuIndex.set(key, current);
  };
  for (const product of products) {
    add(product.sku, { productId: Number(product.id), variantId: null, barcode: product.barcode || "" });
    if (product.barcode) add(product.barcode, { productId: Number(product.id), variantId: null, barcode: product.barcode });
  }
  for (const variant of variants) {
    add(variant.sku, { productId: Number(variant.product_id), variantId: Number(variant.id), barcode: variant.barcode || "" });
    if (variant.barcode) add(variant.barcode, { productId: Number(variant.product_id), variantId: Number(variant.id), barcode: variant.barcode });
  }
  return { skuIndex, products, variants };
}

function matchCode(code, catalog) {
  const matches = catalog.skuIndex.get(preserveItemCode(code).trim()) || [];
  const unique = [];
  for (const match of matches) {
    if (!unique.some((item) => item.productId === match.productId && item.variantId === match.variantId)) unique.push(match);
  }
  if (unique.length === 1) return { ...unique[0], matchStatus: "mapped" };
  if (unique.length > 1) return { matchStatus: "ambiguous" };
  return { matchStatus: "unmatched" };
}

async function productHasVariants(query, productId) {
  try {
    const rows = await query("SELECT id FROM product_variants WHERE product_id = ? LIMIT 1", [productId]);
    return rows.length > 0;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function mappedInventoryUom(query, productId, variantId) {
  const rows = await query(
    "SELECT inventory_uom FROM inventory_item_map WHERE product_id = ? AND ((variant_id IS NULL AND ? IS NULL) OR variant_id = ?) LIMIT 1",
    [productId, variantId, variantId]
  ).catch(() => []);
  const mapped = String(rows[0]?.inventory_uom || "").trim();
  if (mapped) return mapped;
  if (variantId) return "";
  const historical = await loadProductInventoryUom(query, productId).catch(() => ({ uom: "" }));
  return String(historical.uom || "").trim();
}

async function currentOperationalQty(query, { productId, variantId, bucket, forApproval = false }) {
  if (variantId) {
    const rows = await query(
      "SELECT stock_on_hand FROM inventory_variant_stock_counts WHERE variant_id = ? AND bucket = ? LIMIT 1",
      [variantId, bucket]
    ).catch(() => []);
    return rows[0] ? Number(rows[0].stock_on_hand) : null;
  }
  const verified = await query(
    "SELECT counted_qty, operational_application FROM inventory_verified_product_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
    [productId, bucket]
  ).catch(() => []);
  const operational = await query(
    "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
    [productId, bucket]
  ).catch(() => []);
  if (verified[0]) {
    if (
      forApproval
      && operational[0]
      && verified[0].operational_application === "applied"
      && Number(operational[0].stock_on_hand) !== Number(verified[0].counted_qty)
    ) {
      return Number(operational[0].stock_on_hand);
    }
    return Number(verified[0].counted_qty);
  }
  return operational[0] ? Number(operational[0].stock_on_hand) : null;
}

async function writeAudit(query, { sessionId, lineId = null, action, previousQty = null, newQty = null, actorId = null, notes = null }) {
  await query(
    `INSERT INTO inventory_count_audit_logs (session_id, line_id, action, previous_qty, new_qty, actor_id, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [sessionId, lineId, action, previousQty, newQty, actorId, notes]
  );
}

function normalizeBucket(bucket) {
  const value = String(bucket || "").trim().toLowerCase();
  if (value === "shop" || value === "store") return "shop";
  if (value === "warehouse") return "warehouse";
  throw httpError("Count bucket must be shop or warehouse", 422);
}

function parseProposedQty(value) {
  if (value === null || value === undefined || value === "") return { counted: false, qty: null };
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw httpError("Invalid physical count quantity", 422);
  if (parsed < 0) throw httpError("Negative physical counts are not allowed", 422);
  return { counted: true, qty: parsed };
}

export async function listCountCatalog(query, filters = {}) {
  const detection = await detectInventorySchema(query).catch(() => null);
  const historical = detection?.kind === SCHEMA_KIND.HISTORICAL;
  if (!historical) await requireSchema(query);
  const bucket = normalizeBucket(filters.bucket);
  const q = String(filters.q || "").trim();
  const variantsAvailable = await query(
    "SELECT 1 AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'product_variants' LIMIT 1"
  );
  const productBarcode = await columnExists(query, "products", "barcode");
  const variantBarcode = variantsAvailable[0] ? await columnExists(query, "product_variants", "barcode") : false;
  const productBarcodeSelect = productBarcode ? "p.barcode" : "NULL AS barcode";
  const variantBarcodeSelect = variantBarcode ? "v.barcode" : "NULL AS barcode";
  const like = `%${q}%`;
  const productSearchParts = ["p.sku LIKE ?", "p.name LIKE ?"];
  const productSearchValues = q ? [like, like] : [];
  if (q && productBarcode) {
    productSearchParts.push("p.barcode LIKE ?");
    productSearchValues.push(like);
  }
  const variantSearchParts = ["p.sku LIKE ?", "p.name LIKE ?", "v.sku LIKE ?"];
  const variantSearchValues = q ? [like, like, like] : [];
  if (q && productBarcode) {
    variantSearchParts.push("p.barcode LIKE ?");
    variantSearchValues.push(like);
  }
  if (q && variantBarcode) {
    variantSearchParts.push("v.barcode LIKE ?");
    variantSearchValues.push(like);
  }
  const filterSql = [];
  const filterValues = [];
  if (filters.brandId) {
    filterSql.push("p.brand_id = ?");
    filterValues.push(Number(filters.brandId));
  }
  if (filters.categoryId) {
    filterSql.push("p.category_id = ?");
    filterValues.push(Number(filters.categoryId));
  }
  const productWhere = ["p.deleted_at IS NULL", ...filterSql, ...(q ? [`(${productSearchParts.join(" OR ")})`] : [])];
  const variantWhere = ["p.deleted_at IS NULL", ...filterSql, ...(q ? [`(${variantSearchParts.join(" OR ")})`] : [])];
  const productValues = [...filterValues, ...productSearchValues];
  const variantValues = [...filterValues, ...variantSearchValues];
  const sql = variantsAvailable[0]
    ? `SELECT p.id AS product_id, NULL AS variant_id, p.sku AS item_code, ${productBarcodeSelect}, p.name AS product_name, p.image,
              b.name AS brand_name, c.name AS category_name, '' AS variant_title, 0 AS has_variants
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE ${productWhere.join(" AND ")}
          AND NOT EXISTS (SELECT 1 FROM product_variants existing_variant WHERE existing_variant.product_id = p.id)
       UNION ALL
       SELECT p.id AS product_id, v.id AS variant_id, v.sku AS item_code, ${variantBarcodeSelect}, p.name AS product_name,
              COALESCE(NULLIF(v.image, ''), p.image) AS image, b.name AS brand_name, c.name AS category_name,
              COALESCE(v.sku, '') AS variant_title, 1 AS has_variants
         FROM products p
         INNER JOIN product_variants v ON v.product_id = p.id
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE ${variantWhere.join(" AND ")}
        ORDER BY product_name, item_code`
    : `SELECT p.id AS product_id, NULL AS variant_id, p.sku AS item_code, ${productBarcodeSelect}, p.name AS product_name, p.image,
              b.name AS brand_name, c.name AS category_name, '' AS variant_title, 0 AS has_variants
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE ${productWhere.join(" AND ")}
        ORDER BY p.name, p.sku`;
  const rows = await query(sql, variantsAvailable[0] ? [...productValues, ...variantValues] : productValues);
  const recordedByProduct = new Map();
  const recordedByVariant = new Map();
  const stockRows = await query(
    "SELECT product_id, stock_on_hand FROM product_stock_counts WHERE bucket = ?",
    [bucket]
  ).catch(() => []);
  for (const stock of stockRows) {
    recordedByProduct.set(Number(stock.product_id), stock.stock_on_hand === null || stock.stock_on_hand === undefined || stock.stock_on_hand === ""
      ? null
      : Number(stock.stock_on_hand));
  }
  const verifiedRows = await query(
    "SELECT product_id, counted_qty FROM inventory_verified_product_counts WHERE bucket = ?",
    [bucket]
  ).catch(() => []);
  for (const verified of verifiedRows) {
    recordedByProduct.set(Number(verified.product_id), verified.counted_qty === null || verified.counted_qty === undefined || verified.counted_qty === ""
      ? null
      : Number(verified.counted_qty));
  }
  const variantRows = await query(
    "SELECT variant_id, stock_on_hand FROM inventory_variant_stock_counts WHERE bucket = ?",
    [bucket]
  ).catch(() => []);
  for (const variant of variantRows) {
    recordedByVariant.set(Number(variant.variant_id), variant.stock_on_hand === null || variant.stock_on_hand === undefined || variant.stock_on_hand === ""
      ? null
      : Number(variant.stock_on_hand));
  }
  const uomByKey = new Map();
  const mapRows = await query(
    "SELECT product_id, variant_id, inventory_uom FROM inventory_item_map"
  ).catch(() => []);
  for (const mapped of mapRows) {
    const uom = String(mapped.inventory_uom || "").trim();
    if (!uom) continue;
    uomByKey.set(`${Number(mapped.product_id)}:${mapped.variant_id ? Number(mapped.variant_id) : 0}`, uom);
  }
  const unitContext = historical ? await loadUnitConfigContext(query).catch(() => null) : null;
  const items = [];
  for (const row of rows) {
    const productId = Number(row.product_id);
    const variantId = row.variant_id ? Number(row.variant_id) : null;
    const recorded = variantId
      ? (recordedByVariant.has(variantId) ? recordedByVariant.get(variantId) : null)
      : (recordedByProduct.has(productId) ? recordedByProduct.get(productId) : null);
    let inventoryUom = uomByKey.get(`${productId}:${variantId || 0}`) || "";
    if (!inventoryUom && historical && !variantId && unitContext) {
      inventoryUom = uomFromUnitConfigContext(unitContext, productId).uom || "";
    }
    items.push({
      productId,
      variantId,
      itemCode: preserveItemCode(row.item_code),
      barcode: row.barcode || "",
      productName: row.product_name,
      image: row.image || "",
      brand: row.brand_name || "",
      category: row.category_name || "",
      variant: row.variant_title || "",
      recordedQty: recorded,
      recordedLabel: recorded === null ? (historical ? "Not Counted" : "Not Recorded") : recorded,
      inventoryUom,
      hasVariants: Boolean(Number(row.has_variants)),
    });
  }
  return {
    bucket,
    items,
    historical,
    operationalApplication: historical ? "disabled" : undefined,
    shopPhysicalFromBusyMinusWarehouse: false,
  };
}

async function insertSessionLines(query, sessionId, bucket, lines, catalog) {
  for (const line of lines) {
    const match = line.productId
      ? { productId: Number(line.productId), variantId: line.variantId ? Number(line.variantId) : null, matchStatus: "mapped" }
      : matchCode(line.itemCode, catalog);
    const proposed = parseProposedQty(line.proposedQty);
    const previous = match.productId
      ? await currentOperationalQty(query, { productId: match.productId, variantId: match.variantId, bucket })
      : null;
    const mappedUom = match.productId ? await mappedInventoryUom(query, match.productId, match.variantId) : "";
    const lineUom = String(line.uom || mappedUom || "").trim();
    if (mappedUom && lineUom && mappedUom.toLowerCase() !== lineUom.toLowerCase()) {
      throw httpError("Unverified UOM conversion is not allowed", 422);
    }
    const difference = proposed.counted && previous !== null ? Number((proposed.qty - previous).toFixed(6)) : null;
    await query(
      `INSERT INTO inventory_count_lines
        (session_id, item_code, product_id, variant_id, inventory_uom, previous_qty, proposed_qty, quantity_difference, counted, match_status, verification_status, operational_application, notes, source_row)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'pending', ?, ?)`,
      [
        sessionId,
        preserveItemCode(line.itemCode),
        match.productId || null,
        match.variantId || null,
        lineUom || null,
        previous,
        proposed.qty,
        difference,
        proposed.counted ? 1 : 0,
        match.matchStatus,
        line.notes || null,
        line.sourceRow || null,
      ]
    );
  }
}

export async function saveCountDraft(query, payload, admin) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    return saveHistoricalCountDraft(query, payload, admin);
  }
  await requireSchema(query);
  const bucket = normalizeBucket(payload.bucket);
  const catalog = await loadCatalogIndex(query);
  const countedAt = payload.countedAt || new Date();
  let sessionId = payload.sessionId ? Number(payload.sessionId) : null;
  if (sessionId) {
    const existing = await query("SELECT * FROM inventory_count_sessions WHERE id = ? LIMIT 1", [sessionId]);
    if (!existing[0] || existing[0].status !== "draft") throw httpError("Only draft sessions can be edited", 409);
    await query("DELETE FROM inventory_count_lines WHERE session_id = ?", [sessionId]);
    await query(
      "UPDATE inventory_count_sessions SET counted_at = ?, notes = ?, counted_by = ? WHERE id = ?",
      [countedAt, payload.notes || null, admin?.id || null, sessionId]
    );
  } else {
    const insert = await query(
      `INSERT INTO inventory_count_sessions
        (session_ref, bucket, source, status, counted_at, counted_by, notes, synthetic_fixture)
       VALUES (?, ?, 'manual', 'draft', ?, ?, ?, ?)`,
      [sessionRef(), bucket, countedAt, admin?.id || null, payload.notes || null, payload.syntheticFixture ? 1 : 0]
    );
    sessionId = insert.insertId;
  }
  await insertSessionLines(query, sessionId, bucket, payload.lines || [], catalog);
  await writeAudit(query, { sessionId, action: "draft", actorId: admin?.id || null, notes: payload.notes || null });
  return loadCountSession(query, sessionId);
}

export async function submitCountSession(query, sessionId, admin) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    return submitHistoricalCountSession(query, sessionId, admin);
  }
  await requireSchema(query);
  const sessions = await query("SELECT * FROM inventory_count_sessions WHERE id = ? LIMIT 1", [sessionId]);
  const session = sessions[0];
  if (!session) throw httpError("Count session was not found", 404);
  if (!["draft", "conflict"].includes(session.status)) throw httpError("Only draft or conflict sessions can be submitted", 409);
  const lines = await query("SELECT * FROM inventory_count_lines WHERE session_id = ?", [sessionId]);
  const counted = lines.filter((line) => Number(line.counted) === 1);
  if (!counted.length) throw httpError("Submit at least one explicit count, including zero", 422);
  for (const line of counted) {
    if (line.match_status !== "mapped") throw httpError("Unmatched or ambiguous rows cannot be submitted", 422);
    if (!line.inventory_uom) throw httpError("Inventory UOM is required before submission", 422);
    const mappedUom = await mappedInventoryUom(query, line.product_id, line.variant_id);
    if (mappedUom && mappedUom.toLowerCase() !== String(line.inventory_uom).trim().toLowerCase()) {
      throw httpError("Unverified UOM conversion is not allowed", 422);
    }
    if (Number(line.proposed_qty) < 0) throw httpError("Negative physical counts are not allowed", 422);
  }
  await query(
    "UPDATE inventory_count_sessions SET status = 'pending_verification', submitted_by = ?, submitted_at = NOW() WHERE id = ?",
    [admin?.id || null, sessionId]
  );
  await query("UPDATE inventory_count_lines SET verification_status = 'pending' WHERE session_id = ? AND counted = 1", [sessionId]);
  await writeAudit(query, { sessionId, action: "submit", actorId: admin?.id || null });
  return loadCountSession(query, sessionId);
}

async function applyApprovedLine(connection, session, line, admin, reviewedAdjustment) {
  const query = (sql, values = []) => connectionQuery(connection, sql, values);
  const productId = Number(line.product_id);
  const variantId = line.variant_id ? Number(line.variant_id) : null;
  const proposed = Number(line.proposed_qty);
  if (variantId) {
    await query("SELECT id FROM inventory_variant_stock_counts WHERE variant_id = ? AND bucket = ? FOR UPDATE", [variantId, session.bucket]).catch(() => []);
  } else {
    await query("SELECT id FROM product_stock_counts WHERE product_id = ? AND bucket = ? FOR UPDATE", [productId, session.bucket]).catch(() => []);
    await query("SELECT id FROM inventory_verified_product_counts WHERE product_id = ? AND bucket = ? FOR UPDATE", [productId, session.bucket]).catch(() => []);
  }
  const mappedUom = await mappedInventoryUom(query, productId, variantId);
  if (mappedUom && String(line.inventory_uom || "").trim() && mappedUom.toLowerCase() !== String(line.inventory_uom).trim().toLowerCase()) {
    throw httpError("Unverified UOM conversion is not allowed", 422);
  }
  const current = await currentOperationalQty(query, { productId, variantId, bucket: session.bucket, forApproval: true });
  if (current !== null && line.previous_qty !== null && Number(line.previous_qty) !== current && !reviewedAdjustment) {
    throw httpError("Stock moved after counting. Recount or submit an explicitly reviewed adjustment.", 409);
  }
  if (variantId) {
    const aggregate = await query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
      [productId, session.bucket]
    ).catch(() => []);
    if (aggregate[0]) {
      await query(
        `INSERT INTO inventory_variant_reconciliations (product_id, bucket, historical_aggregate_qty, status, notes)
         VALUES (?, ?, ?, 'pending', 'Historical aggregate count retained until explicit variant reconciliation')
         ON DUPLICATE KEY UPDATE historical_aggregate_qty = VALUES(historical_aggregate_qty)`,
        [productId, session.bucket, aggregate[0].stock_on_hand]
      );
    }
    await query(
      `INSERT INTO inventory_variant_stock_counts
        (product_id, variant_id, bucket, stock_on_hand, inventory_uom, verified, counted_at, counted_by, session_id)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand), inventory_uom = VALUES(inventory_uom),
         verified = 1, counted_at = VALUES(counted_at), counted_by = VALUES(counted_by), session_id = VALUES(session_id)`,
      [productId, variantId, session.bucket, proposed, line.inventory_uom, session.counted_at, admin?.id || null, session.id]
    );
    await query(
      "UPDATE inventory_count_lines SET verification_status = 'verified', operational_application = 'applied' WHERE id = ?",
      [line.id]
    );
    await writeAudit(query, {
      sessionId: session.id,
      lineId: line.id,
      action: "apply_variant",
      previousQty: current,
      newQty: proposed,
      actorId: admin?.id || null,
    });
    return;
  }

  if (await productHasVariants(query, productId)) {
    throw httpError("Variant products require explicit variant counts. Aggregate product counts are not copied onto variants.", 422);
  }

  await query(
    `INSERT INTO inventory_verified_product_counts
      (product_id, bucket, counted_qty, inventory_uom, verified, operational_application, counted_at, counted_by, session_id)
     VALUES (?, ?, ?, ?, 1, 'pending', ?, ?, ?)
     ON DUPLICATE KEY UPDATE counted_qty = VALUES(counted_qty), inventory_uom = VALUES(inventory_uom), verified = 1,
       operational_application = 'pending', counted_at = VALUES(counted_at), counted_by = VALUES(counted_by), session_id = VALUES(session_id)`,
    [productId, session.bucket, proposed, line.inventory_uom, session.counted_at, admin?.id || null, session.id]
  );

  let application = "pending";
  if (integerCompatibleQuantity(proposed) && isolatedOperationalApplicationEnabled()) {
    const existing = await query(
      "SELECT stock_on_hand, reorder_level FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
      [productId, session.bucket]
    );
    const previousOperational = existing[0] ? Number(existing[0].stock_on_hand) : 0;
    const nextStock = Math.round(proposed);
    await query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, ?, ?, 0, ?)
       ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand)`,
      [productId, session.bucket, nextStock, existing[0]?.reorder_level || 0]
    );
    await query(
      `INSERT INTO product_stock_audit_logs
        (product_id, bucket, previous_stock, new_stock, previous_reorder_level, new_reorder_level, adjustment_type, quantity_delta, reason, changed_by, actor)
       VALUES (?, ?, ?, ?, ?, ?, 'count_approval', ?, ?, ?, ?)`,
      [
        productId,
        session.bucket,
        previousOperational,
        nextStock,
        existing[0]?.reorder_level || 0,
        existing[0]?.reorder_level || 0,
        nextStock - previousOperational,
        `Approved count session ${session.session_ref}`,
        admin?.id || null,
        admin?.name || admin?.email || "Approver",
      ]
    ).catch(() => {});
    application = "applied";
    await query(
      "UPDATE inventory_verified_product_counts SET operational_application = 'applied' WHERE product_id = ? AND bucket = ?",
      [productId, session.bucket]
    );
  } else if (!integerCompatibleQuantity(proposed)) {
    application = "pending";
  } else {
    application = "pending";
  }

  await query(
    "UPDATE inventory_count_lines SET verification_status = 'verified', operational_application = ? WHERE id = ?",
    [application, line.id]
  );
  await writeAudit(query, {
    sessionId: session.id,
    lineId: line.id,
    action: application === "applied" ? "apply_product" : "verify_pending_operational",
    previousQty: current,
    newQty: proposed,
    actorId: admin?.id || null,
    notes: application === "pending" ? "Operational application pending" : null,
  });
}

async function writeReconciliationRefs(connection, session, lines) {
  const query = (sql, values = []) => connectionQuery(connection, sql, values);
  const snapshots = await query(
    "SELECT id FROM busy_stock_snapshots WHERE status = 'confirmed' ORDER BY snapshot_date DESC, id DESC LIMIT 1"
  ).catch(() => []);
  const busySnapshotId = snapshots[0]?.id || null;
  for (const line of lines) {
    const shop = await query(
      `SELECT session_id FROM ${line.variant_id ? "inventory_variant_stock_counts" : "inventory_verified_product_counts"}
        WHERE ${line.variant_id ? "variant_id" : "product_id"} = ? AND bucket = 'shop' LIMIT 1`,
      [line.variant_id || line.product_id]
    ).catch(() => []);
    const warehouse = await query(
      `SELECT session_id FROM ${line.variant_id ? "inventory_variant_stock_counts" : "inventory_verified_product_counts"}
        WHERE ${line.variant_id ? "variant_id" : "product_id"} = ? AND bucket = 'warehouse' LIMIT 1`,
      [line.variant_id || line.product_id]
    ).catch(() => []);
    await query(
      `INSERT INTO inventory_reconciliation_refs
        (product_id, variant_id, item_code, busy_snapshot_id, shop_session_id, warehouse_session_id, shop_count_version, warehouse_count_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        line.product_id,
        line.variant_id,
        preserveItemCode(line.item_code),
        busySnapshotId,
        shop[0]?.session_id || (session.bucket === "shop" ? session.id : null),
        warehouse[0]?.session_id || (session.bucket === "warehouse" ? session.id : null),
        shop[0]?.session_id || (session.bucket === "shop" ? session.id : null),
        warehouse[0]?.session_id || (session.bucket === "warehouse" ? session.id : null),
      ]
    ).catch(() => {});
  }
}

export async function approveCountSession(query, sessionId, admin, { reviewedAdjustment = false, notes = "", lineIds = [] } = {}) {
  if (!canApproveCounts(admin)) throw httpError("Count approval permission is required", 403);
  if (await historicalSchemaUsesPersistence(query)) {
    return approveHistoricalCountSession(query, sessionId, admin, { lineIds, notes });
  }
  await refuseHistoricalInventoryWrite(query, "Historical physical counts stay read-only");
  await requireSchema(query);
  const connection = await getConnection();
  try {
    const lockRows = await connectionQuery(connection, "SELECT GET_LOCK(?, 30) AS locked", ["inventory_count_apply"]);
    if (Number(lockRows[0]?.locked) !== 1) throw httpError("Another count approval is already running", 409);
    await connectionQuery(connection, "START TRANSACTION");
    const sessions = await connectionQuery(connection, "SELECT * FROM inventory_count_sessions WHERE id = ? LIMIT 1 FOR UPDATE", [sessionId]);
    const session = sessions[0];
    if (!session) throw httpError("Count session was not found", 404);
    if (session.status === "approved" || session.status === "applied") throw httpError("This count session was already approved", 409);
    if (!["pending_verification", "under_review"].includes(session.status)) throw httpError("Only submitted or under-review sessions can be approved", 409);
    const newer = await connectionQuery(
      connection,
      `SELECT newer_session.id
         FROM inventory_count_sessions newer_session
         INNER JOIN inventory_count_lines newer_line ON newer_line.session_id = newer_session.id AND newer_line.counted = 1
         INNER JOIN inventory_count_lines current_line ON current_line.session_id = ? AND current_line.counted = 1
           AND current_line.product_id <=> newer_line.product_id
           AND current_line.variant_id <=> newer_line.variant_id
        WHERE newer_session.bucket = ?
          AND newer_session.status IN ('approved', 'applied')
          AND newer_session.counted_at > ?
        LIMIT 1`,
      [sessionId, session.bucket, session.counted_at]
    );
    if (newer.length) throw httpError("A newer verified count session already exists", 409);
    const lines = await connectionQuery(
      connection,
      "SELECT * FROM inventory_count_lines WHERE session_id = ? AND counted = 1",
      [sessionId]
    );
    try {
      for (const line of lines) {
        await applyApprovedLine(connection, session, line, admin, reviewedAdjustment);
      }
    } catch (error) {
      if (error.status === 409 && /Stock moved after counting/.test(error.message)) {
        await connectionQuery(connection, "ROLLBACK");
        await connectionQuery(connection, "UPDATE inventory_count_sessions SET status = 'conflict' WHERE id = ?", [sessionId]);
        await connectionQuery(
          connection,
          "INSERT INTO inventory_count_audit_logs (session_id, action, actor_id, notes) VALUES (?, 'conflict', ?, ?)",
          [sessionId, admin?.id || null, error.message]
        );
        error.conflictCommitted = true;
      }
      throw error;
    }
    const pendingOperational = await connectionQuery(
      connection,
      "SELECT id FROM inventory_count_lines WHERE session_id = ? AND counted = 1 AND operational_application = 'pending' LIMIT 1",
      [sessionId]
    );
    await connectionQuery(
      connection,
      "UPDATE inventory_count_sessions SET status = ?, approved_by = ?, approved_at = NOW(), applied_by = ?, applied_at = IF(? = 'applied', NOW(), NULL) WHERE id = ?",
      [pendingOperational.length ? "approved" : "applied", admin?.id || null, admin?.id || null, pendingOperational.length ? "approved" : "applied", sessionId]
    );
    await connectionQuery(
      connection,
      "INSERT INTO inventory_count_audit_logs (session_id, action, actor_id, notes) VALUES (?, 'approve', ?, ?)",
      [sessionId, admin?.id || null, notes || null]
    );
    await writeReconciliationRefs(connection, session, lines);
    await connectionQuery(connection, "COMMIT");
    return loadCountSession(query, sessionId);
  } catch (error) {
    if (!error.conflictCommitted) await connectionQuery(connection, "ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await connectionQuery(connection, "SELECT RELEASE_LOCK(?)", ["inventory_count_apply"]).catch(() => {});
    connection.release();
  }
}

export async function reviewCountSession(query, sessionId, admin) {
  if (await historicalSchemaUsesPersistence(query)) {
    return startCountReview(query, sessionId, admin);
  }
  await requireSchema(query);
  if (!canApproveCounts(admin)) throw httpError("Count review permission is required", 403);
  const sessions = await query("SELECT * FROM inventory_count_sessions WHERE id = ? LIMIT 1", [sessionId]);
  if (!sessions[0]) throw httpError("Count session was not found", 404);
  if (sessions[0].status !== "pending_verification") throw httpError("Only submitted sessions can move Under Review", 409);
  await query("UPDATE inventory_count_sessions SET status = 'under_review' WHERE id = ?", [sessionId]);
  await writeAudit(query, { sessionId, action: "under_review", actorId: admin?.id || null });
  return loadCountSession(query, sessionId);
}

export async function rejectCountSession(query, sessionId, admin, reason = "", lineIds = []) {
  if (!canApproveCounts(admin)) throw httpError("Count approval permission is required", 403);
  if (!String(reason || "").trim()) throw httpError("A rejection or correction reason is required", 422);
  if (await historicalSchemaUsesPersistence(query)) {
    return rejectHistoricalCountSession(query, sessionId, admin, { reason, lineIds });
  }
  await requireSchema(query);
  const sessions = await query("SELECT * FROM inventory_count_sessions WHERE id = ? LIMIT 1", [sessionId]);
  if (!sessions[0]) throw httpError("Count session was not found", 404);
  if (!["pending_verification", "under_review"].includes(sessions[0].status)) throw httpError("Only submitted or under-review sessions can be rejected", 409);
  await query(
    "UPDATE inventory_count_sessions SET status = 'rejected', rejected_by = ?, rejected_at = NOW(), rejection_reason = ? WHERE id = ?",
    [admin?.id || null, reason || "Rejected", sessionId]
  );
  await query("UPDATE inventory_count_lines SET verification_status = 'rejected' WHERE session_id = ?", [sessionId]);
  await writeAudit(query, { sessionId, action: "reject", actorId: admin?.id || null, notes: reason || "Rejected" });
  return loadCountSession(query, sessionId);
}

export async function loadCountSession(query, sessionId) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    return (await loadHistoricalWorkflowSession(query, sessionId)) || loadHistoricalCountSession(query, sessionId);
  }
  const sessions = await query("SELECT * FROM inventory_count_sessions WHERE id = ? LIMIT 1", [sessionId]);
  if (!sessions[0]) return null;
  const lines = await query("SELECT * FROM inventory_count_lines WHERE session_id = ? ORDER BY id", [sessionId]);
  const audit = await query("SELECT * FROM inventory_count_audit_logs WHERE session_id = ? ORDER BY id", [sessionId]);
  return { session: sessions[0], lines, audit };
}

export async function listCountSessions(query, filters = {}) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    if (!(await historicalCountStagingReady(query))) return [];
    const rows = await query(
      "SELECT * FROM inventory_sheet_sync_history WHERE status IN ('count_draft', 'count_submitted', 'count_under_review', 'count_approved', 'count_rejected', 'count_claim') ORDER BY id DESC LIMIT 100"
    ).catch(() => []);
    return rows
      .map((row) => historicalSessionFromHistory(row))
      .filter((session) => !filters.bucket || session.bucket === normalizeBucket(filters.bucket));
  }
  if (!(await schemaReady(query))) return [];
  const where = [];
  const values = [];
  if (filters.bucket) {
    where.push("bucket = ?");
    values.push(normalizeBucket(filters.bucket));
  }
  if (filters.status) {
    where.push("status = ?");
    values.push(filters.status);
  }
  return query(
    `SELECT * FROM inventory_count_sessions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT 100`,
    values
  );
}

export async function inspectCountWorkbook(buffer, fileName) {
  const workbook = await readInventoryWorkbook(buffer, fileName);
  return {
    fileName,
    fileSha256: sha256(buffer),
    syntheticFixture: /synthetic/i.test(fileName),
    worksheets: workbook.map((sheet) => ({
      name: sheet.name,
      rowCount: sheet.rows.length,
      headerSuggestions: [1, 2, 3].map((headerRow) => {
        const headers = headerCells(sheet, headerRow);
        return { headerRow, headers: headers.map((header) => header.header), mapping: suggestCountColumnMapping(headers) };
      }),
    })),
  };
}

function countSemanticHash(rows, bucket) {
  return sha256(
    rows
      .filter((row) => row.matchStatus === "mapped" && row.countQty !== null)
      .map((row) => `${bucket}|${row.itemCode}|${row.countQty}|${row.uom}|${row.productId || ""}|${row.variantId || ""}`)
      .sort()
      .join("\n")
  );
}

export async function previewCountImport(query, payload, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical physical counts stay read-only");
  await requireSchema(query);
  const bucket = normalizeBucket(payload.bucket);
  const workbook = await readInventoryWorkbook(payload.buffer, payload.fileName);
  const sheet = worksheetMatrix(workbook, payload.worksheetName);
  const mapped = mapCountWorksheetRows(sheet, { headerRow: payload.headerRow, mapping: payload.mapping || {} });
  if (!mapped.ok) throw httpError(`Required mapping is incomplete: ${mapped.missing.join(", ")}`, 422);
  const catalog = await loadCatalogIndex(query);
  const seen = new Map();
  const rows = [];
  for (const row of mapped.rows) {
    const errors = [...row.errors];
    const code = preserveItemCode(row.itemCode).trim();
    if (code) seen.set(code, (seen.get(code) || 0) + 1);
    const match = row.itemCodeOk ? matchCode(row.itemCode, catalog) : { matchStatus: "invalid" };
    if (match.matchStatus === "unmatched") errors.push("Unmatched item code");
    if (match.matchStatus === "ambiguous") errors.push("Ambiguous SKU match");
    if (match.productId) {
      const mappedUom = await mappedInventoryUom(query, match.productId, match.variantId);
      if (mappedUom && row.uom && mappedUom.toLowerCase() !== String(row.uom).trim().toLowerCase()) {
        errors.push("Unverified UOM conversion is not allowed");
      }
    }
    rows.push({
      ...row,
      itemCode: preserveItemCode(row.itemCode),
      matchStatus: errors.length ? (match.matchStatus === "mapped" ? "invalid" : match.matchStatus) : match.matchStatus,
      productId: match.productId || null,
      variantId: match.variantId || null,
      errors,
    });
  }
  for (const row of rows) {
    const code = preserveItemCode(row.itemCode).trim();
    if (code && seen.get(code) > 1) {
      row.errors.push("Duplicate item code");
      row.matchStatus = "duplicate";
    }
  }
  const previewToken = token();
  const fileSha256 = sha256(payload.buffer);
  const semanticSha256 = countSemanticHash(rows, bucket);
  const preview = {
    previewToken,
    bucket,
    fileName: payload.fileName,
    fileSha256,
    semanticSha256,
    worksheetName: sheet.name,
    headerRow: Number(payload.headerRow) || 1,
    mapping: payload.mapping || {},
    syntheticFixture: /synthetic/i.test(payload.fileName),
    summary: {
      totalRows: rows.length,
      accepted: rows.filter((row) => row.matchStatus === "mapped" && row.errors.length === 0).length,
      rejected: rows.filter((row) => row.matchStatus !== "mapped" || row.errors.length > 0).length,
    },
    rows,
  };
  await query(
    `INSERT INTO inventory_count_previews
      (preview_token, bucket, file_name, file_sha256, semantic_sha256, mapping_json, preview_json, created_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 2 HOUR))`,
    [previewToken, bucket, payload.fileName, fileSha256, semanticSha256, JSON.stringify(payload.mapping || {}), JSON.stringify(preview), admin?.id || null]
  );
  return preview;
}

export async function confirmCountImport(query, { previewToken, buffer, admin }) {
  await refuseHistoricalInventoryWrite(query, "Historical physical counts stay read-only");
  await requireSchema(query);
  const connection = await getConnection();
  try {
    const lockRows = await connectionQuery(connection, "SELECT GET_LOCK(?, 30) AS locked", ["inventory_count_import"]);
    if (Number(lockRows[0]?.locked) !== 1) throw httpError("Another count import is already running", 409);
    await connectionQuery(connection, "START TRANSACTION");
    const previews = await connectionQuery(connection, "SELECT * FROM inventory_count_previews WHERE preview_token = ? LIMIT 1", [previewToken]);
    const previewRow = previews[0];
    if (!previewRow) throw httpError("Preview token was not found", 404);
    if (new Date(previewRow.expires_at).getTime() < Date.now()) throw httpError("Preview has expired", 409);
    const uploadedHash = sha256(buffer);
    if (String(previewRow.file_sha256) !== uploadedHash) throw httpError("Confirmation file does not match the preview", 409);
    const duplicateFile = await connectionQuery(connection, "SELECT id FROM inventory_count_sessions WHERE file_sha256 = ? LIMIT 1", [uploadedHash]);
    if (duplicateFile.length) throw httpError("This count workbook was already imported", 409);
    const preview = typeof previewRow.preview_json === "string" ? JSON.parse(previewRow.preview_json) : previewRow.preview_json;
    const duplicateSemantic = await connectionQuery(connection, "SELECT id FROM inventory_count_sessions WHERE semantic_sha256 = ? LIMIT 1", [preview.semanticSha256]);
    if (duplicateSemantic.length) throw httpError("An equivalent count session was already imported", 409);
    const accepted = (preview.rows || []).filter((row) => row.matchStatus === "mapped" && (!row.errors || row.errors.length === 0));
    if (!accepted.length) throw httpError("No valid counted rows are available to confirm", 422);
    const countedAt = accepted.find((row) => row.countDate)?.countDate || new Date();
    const insert = await connectionQuery(
      connection,
      `INSERT INTO inventory_count_sessions
        (session_ref, bucket, source, status, counted_at, counted_by, submitted_by, submitted_at, file_name, file_sha256, semantic_sha256, mapping_json, synthetic_fixture)
       VALUES (?, ?, 'excel', 'pending_verification', ?, ?, ?, NOW(), ?, ?, ?, ?, ?)`,
      [sessionRef(), preview.bucket, countedAt, admin?.id || null, admin?.id || null, preview.fileName, preview.fileSha256, preview.semanticSha256, JSON.stringify(preview.mapping || {}), preview.syntheticFixture ? 1 : 0]
    );
    const sessionId = insert.insertId;
    const catalogQuery = (sql, values = []) => connectionQuery(connection, sql, values);
    for (const row of preview.rows || []) {
      const previous = row.productId
        ? await currentOperationalQty(catalogQuery, { productId: row.productId, variantId: row.variantId, bucket: preview.bucket })
        : null;
      const counted = row.matchStatus === "mapped" && row.countQty !== null && (!row.errors || row.errors.length === 0);
      if (counted) {
        const mappedUom = await mappedInventoryUom(catalogQuery, row.productId, row.variantId);
        if (mappedUom && row.uom && mappedUom.toLowerCase() !== String(row.uom).trim().toLowerCase()) {
          throw httpError("Unverified UOM conversion is not allowed", 422);
        }
      }
      await connectionQuery(
        connection,
        `INSERT INTO inventory_count_lines
          (session_id, item_code, product_id, variant_id, inventory_uom, previous_qty, proposed_qty, quantity_difference, counted, match_status, verification_status, operational_application, source_row)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [
          sessionId,
          preserveItemCode(row.itemCode),
          row.productId,
          row.variantId,
          row.uom || null,
          previous,
          counted ? row.countQty : row.countQty,
          counted && previous !== null ? Number((row.countQty - previous).toFixed(6)) : null,
          counted ? 1 : 0,
          row.matchStatus,
          counted ? "pending" : "rejected",
          row.rowNumber,
        ]
      );
    }
    await connectionQuery(
      connection,
      "INSERT INTO inventory_count_audit_logs (session_id, action, actor_id, notes) VALUES (?, 'import_confirm', ?, ?)",
      [sessionId, admin?.id || null, preview.fileName]
    );
    await connectionQuery(connection, "COMMIT");
    return { sessionId, accepted: accepted.length, rejected: preview.summary.rejected, operationalStockChanged: false };
  } catch (error) {
    await connectionQuery(connection, "ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await connectionQuery(connection, "SELECT RELEASE_LOCK(?)", ["inventory_count_import"]).catch(() => {});
    connection.release();
  }
}

export async function reviewVariantReconciliation(query, { productId, bucket, notes, admin }) {
  if (!canApproveCounts(admin)) throw httpError("Count approval permission is required", 403);
  await requireSchema(query);
  const normalized = normalizeBucket(bucket);
  const variants = await query("SELECT id FROM product_variants WHERE product_id = ?", [productId]);
  if (!variants.length) throw httpError("Variant reconciliation applies only to variant products", 422);
  for (const variant of variants) {
    const counts = await query(
      "SELECT id FROM inventory_variant_stock_counts WHERE variant_id = ? AND bucket = ? AND verified = 1 LIMIT 1",
      [variant.id, normalized]
    );
    if (!counts.length) throw httpError("Every variant must be counted before aggregate reconciliation", 422);
  }
  await query(
    `INSERT INTO inventory_variant_reconciliations (product_id, bucket, status, reviewed_by, reviewed_at, notes)
     VALUES (?, ?, 'reviewed', ?, NOW(), ?)
     ON DUPLICATE KEY UPDATE status = 'reviewed', reviewed_by = VALUES(reviewed_by), reviewed_at = NOW(), notes = VALUES(notes)`,
    [productId, normalized, admin?.id || null, notes || "Historical aggregate retained; variant counts activated"]
  );
  return { productId: Number(productId), bucket: normalized, status: "reviewed", aggregateReplaced: false };
}

export { integerCompatibleQuantity };
