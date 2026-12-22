import crypto from "node:crypto";
import {
  classifySnapshotBoundary,
  headerCells,
  mapRegisterWorksheetRows,
  requireRegisterImportType,
  suggestRegisterColumnMapping,
  worksheetLooksLikeIncompleteFinancialSheet,
} from "./inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "./inventory-spreadsheet-reader.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { loadLatestVerifiedSnapshotDate } from "./inventory-historical-adapter.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { loadUnitConfigContext, uomFromUnitConfigContext } from "./inventory-unit-config.js";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function registerMatchingSha256(lines) {
  const payload = (lines || [])
    .map((line) => [
      line.rowNumber,
      preserveItemCode(line.itemCode || ""),
      line.matchStatus || "",
      line.productId || "",
      line.variantId || "",
      line.reviewStatus || "",
      (line.errors || []).join("|"),
    ].join("\t"))
    .join("\n");
  return sha256(payload);
}

function token() {
  return crypto.randomBytes(24).toString("hex");
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_import_previews LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function loadCatalogIndex(query) {
  const products = await query(
    "SELECT id, sku FROM products WHERE deleted_at IS NULL AND sku IS NOT NULL AND sku <> ''"
  );
  let variants = [];
  try {
    variants = await query("SELECT id, product_id, sku FROM product_variants WHERE sku IS NOT NULL AND sku <> ''");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  let maps = [];
  try {
    maps = await query(`
      SELECT map_row.item_code, map_row.product_id, map_row.variant_id, map_row.inventory_uom
        FROM inventory_item_map map_row
        INNER JOIN products p ON p.id = map_row.product_id AND p.deleted_at IS NULL
        LEFT JOIN product_variants v ON v.id = map_row.variant_id
       WHERE map_row.mapping_status = 'mapped'
         AND (map_row.variant_id IS NULL OR v.id IS NOT NULL)
    `);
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
  for (const product of products) add(product.sku, { productId: Number(product.id), variantId: null, source: "product_sku" });
  for (const variant of variants) {
    add(variant.sku, { productId: Number(variant.product_id), variantId: Number(variant.id), source: "variant_sku" });
  }
  const mapIndex = new Map();
  for (const row of maps) {
    mapIndex.set(preserveItemCode(row.item_code).trim(), {
      productId: Number(row.product_id),
      variantId: row.variant_id ? Number(row.variant_id) : null,
      inventoryUom: row.inventory_uom || "",
      source: "explicit_map",
    });
  }
  return { skuIndex, mapIndex };
}

function matchRow(row, catalog) {
  const code = preserveItemCode(row.itemCode).trim();
  if (!code) return { matchStatus: "invalid" };
  if (catalog.mapIndex.has(code)) return { ...catalog.mapIndex.get(code), matchStatus: "mapped" };
  const matches = catalog.skuIndex.get(code) || [];
  if (matches.length === 1) return { ...matches[0], inventoryUom: "", matchStatus: "mapped" };
  if (matches.length > 1) return { matchStatus: "ambiguous" };
  return { matchStatus: "unmatched" };
}

async function loadWebsiteOrders(query, billNumbers) {
  const unique = [...new Set(billNumbers.filter(Boolean))];
  if (!unique.length) return new Map();
  const found = new Map();
  try {
    const placeholders = unique.map(() => "?").join(",");
    const rows = await query(
      `SELECT id, order_number, CAST(sequential_order_no AS CHAR) AS sequential_order_no, order_status, payment_status, physical_stock_deducted_at
         FROM orders
        WHERE order_number IN (${placeholders})
           OR CAST(sequential_order_no AS CHAR) IN (${placeholders})`,
      [...unique, ...unique]
    );
    for (const row of rows) {
      const keys = [String(row.order_number || ""), String(row.sequential_order_no || "")].filter(Boolean);
      for (const key of keys) {
        const current = found.get(key);
        if (current && Number(current.id) !== Number(row.id)) {
          found.set(key, { ...current, ambiguous: true });
        } else {
          found.set(key, row);
        }
      }
    }
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR") {
      try {
        const placeholders = unique.map(() => "?").join(",");
        const rows = await query(
          `SELECT id, order_number, CAST(sequential_order_no AS CHAR) AS sequential_order_no, order_status, payment_status
             FROM orders
            WHERE order_number IN (${placeholders})
               OR CAST(sequential_order_no AS CHAR) IN (${placeholders})`,
          [...unique, ...unique]
        );
        for (const row of rows) {
          const keys = [String(row.order_number || ""), String(row.sequential_order_no || "")].filter(Boolean);
          for (const key of keys) found.set(key, row);
        }
      } catch (inner) {
        if (inner?.code !== "ER_NO_SUCH_TABLE" && inner?.errno !== 1146 && inner?.code !== "ER_BAD_FIELD_ERROR") throw inner;
      }
    } else if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) {
      throw error;
    }
  }
  return found;
}

async function loadWebsiteOrderItems(query, orderIds) {
  const found = new Map();
  const unique = [...new Set((orderIds || []).filter(Boolean))];
  if (!query || !unique.length) return found;
  try {
    const placeholders = unique.map(() => "?").join(",");
    const rows = await query(
      `SELECT id, order_id, product_id, variant_sku
         FROM order_items
        WHERE order_id IN (${placeholders})`,
      unique
    );
    for (const row of rows) {
      const key = `${row.order_id}|${preserveItemCode(row.variant_sku || "").trim()}`;
      found.set(key, row);
      found.set(`${row.order_id}|product:${row.product_id || ""}`, row);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146 && error?.code !== "ER_BAD_FIELD_ERROR") throw error;
  }
  return found;
}

async function loadBtcReferences(query) {
  const found = new Map();
  if (!query) return found;
  try {
    const rows = await query(
      `SELECT btc.id, product_row.sku
         FROM bill_to_cut_records btc
         LEFT JOIN products product_row ON product_row.id = btc.product_id`
    );
    for (const row of rows) {
      const sku = preserveItemCode(row.sku).trim();
      if (sku) found.set(sku, row.id == null ? `BTC-HIST-${sku}` : `BTC-HIST-${row.id}`);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146 && error?.code !== "ER_BAD_FIELD_ERROR") throw error;
  }
  return found;
}

async function loadLatestSnapshotDate(query) {
  if (!query) return "";
  return loadLatestVerifiedSnapshotDate(query);
}

function stockImpactFor(importType) {
  if (importType === "delivery_challan") return "pending_sample_and_business_rule";
  return "preview_only_not_posted";
}

function classifySheet(sheet) {
  const headers = headerCells(sheet, 1);
  return {
    name: sheet.name,
    rowCount: sheet.rows.length,
    incompleteFinancialSheet: worksheetLooksLikeIncompleteFinancialSheet(headers),
    headerSuggestions: [1, 2, 3].map((headerRow) => {
      const nextHeaders = headerCells(sheet, headerRow);
      return {
        headerRow,
        headers: nextHeaders.map((header) => header.header),
        mapping: suggestRegisterColumnMapping(nextHeaders),
      };
    }),
  };
}

export async function inspectBusyRegisterWorkbook(buffer, fileName) {
  const workbook = await readInventoryWorkbook(buffer, fileName);
  return {
    fileName,
    fileSha256: sha256(buffer),
    syntheticFixture: /synthetic/i.test(fileName),
    officialBusyFormat: !/synthetic/i.test(fileName),
    importTypeRequired: true,
    worksheets: workbook.map(classifySheet),
  };
}

function previousLineKeys(previews, importType) {
  const keys = new Set();
  for (const preview of previews) {
    let payload = preview.preview_json;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { payload = {}; }
    }
    if (payload?.importType !== importType) continue;
    for (const line of payload.lines || []) {
      if (line.lineIdentity) keys.add(line.lineIdentity);
      if (line.billNo && line.itemCode) {
        keys.add(`${importType}|${line.billNo}|${line.itemCode}|${line.qty}|${line.unit}|${line.barcode}|${line.itemAmount ?? ""}`);
      }
    }
  }
  return keys;
}

export async function previewBusyRegisterImport(query, {
  buffer,
  fileName,
  worksheetName,
  headerRow = 1,
  mapping = {},
  importType,
  adminId = null,
  snapshotEndDate = "",
  persist = true,
}) {
  const resolvedType = requireRegisterImportType(importType);
  const workbook = await readInventoryWorkbook(buffer, fileName);
  const sheet = worksheetMatrix(workbook, worksheetName);
  const headers = headerCells(sheet, headerRow);
  if (worksheetLooksLikeIncompleteFinancialSheet(headers)) {
    const error = new Error("This worksheet has financial details without transaction identities and cannot be imported as a register");
    error.status = 422;
    throw error;
  }
  const suggested = Object.keys(mapping || {}).length ? mapping : suggestRegisterColumnMapping(headers);
  const mapped = mapRegisterWorksheetRows(sheet, { headerRow, mapping: suggested, importType: resolvedType });
  if (!mapped.ok) {
    const error = new Error(`Required mapping is incomplete: ${mapped.missing.join(", ")}`);
    error.status = 422;
    throw error;
  }

  let catalog = { skuIndex: new Map(), mapIndex: new Map() };
  let websiteOrders = new Map();
  let previousKeys = new Set();
  const ready = query ? await schemaReady(query) : false;
  let resolvedSnapshotEndDate = String(snapshotEndDate || "").slice(0, 10);
  let historicalContext = null;
  if (query) {
    try {
      catalog = await loadCatalogIndex(query);
      const detection = await detectInventorySchema(query);
      if (detection.kind === SCHEMA_KIND.HISTORICAL) {
        historicalContext = await loadUnitConfigContext(query);
      }
    } catch (error) {
      if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
    }
    if (resolvedType === "sales") {
      websiteOrders = await loadWebsiteOrders(query, mapped.rows.map((row) => row.billNo));
    }
    if (!resolvedSnapshotEndDate) resolvedSnapshotEndDate = await loadLatestSnapshotDate(query);
    if (ready) {
      const previous = await query(
        "SELECT preview_json FROM inventory_import_previews WHERE import_kind = ? ORDER BY id DESC LIMIT 50",
        [`busy_${resolvedType}_register`]
      );
      previousKeys = previousLineKeys(previous, resolvedType);
    }
  }

  const lines = mapped.rows.map((row) => {
    const errors = [...row.errors];
    const match = row.itemCodeOk ? matchRow(row, catalog) : { matchStatus: "invalid" };
    if (historicalContext && match.matchStatus === "mapped" && match.productId && !match.variantId) {
      const mappedUom = uomFromUnitConfigContext(historicalContext, match.productId);
      match.inventoryUom = mappedUom.blocked ? "" : mappedUom.uom;
    }
    if (match.matchStatus === "unmatched") errors.push("Unmatched item code");
    if (match.matchStatus === "ambiguous") errors.push("Ambiguous SKU match");
    if (match.matchStatus === "mapped" && !String(match.inventoryUom || "").trim()) {
      errors.push("Inventory UOM is not mapped");
    }
    if (row.materialCentreStatus === "unresolved") errors.push("Material centre Main Store is unresolved");
    const websiteOrder = resolvedType === "sales" ? websiteOrders.get(String(row.billNo || "")) : null;
    const ambiguousWebsiteIdentity = Boolean(websiteOrder?.ambiguous);
    const websiteAlreadyDeducted = Boolean(websiteOrder && !websiteOrder.ambiguous && !/cancel/i.test(String(websiteOrder.order_status || "")));
    const physicalAlreadyDeducted = Boolean(websiteAlreadyDeducted && websiteOrder.physical_stock_deducted_at);
    if (websiteAlreadyDeducted) errors.push("Website order already deducted by checkout or dispatch");
    if (physicalAlreadyDeducted) errors.push("Physical stock already deducted at dispatch");
    const websiteIdentityEstablished = resolvedType !== "sales" || (Boolean(websiteOrder) && !ambiguousWebsiteIdentity);
    if (resolvedType === "sales" && ambiguousWebsiteIdentity) errors.push("Ambiguous website order identity; manual review required");
    if (resolvedType === "sales" && !websiteOrder) errors.push("Website order identity cannot be established; manual review required");
    const snapshotBoundary = classifySnapshotBoundary(row.date, resolvedSnapshotEndDate);
    if (snapshotBoundary === "pre_snapshot") errors.push("Transaction is already included in the BUSY snapshot and must not be replayed");
    if (snapshotBoundary === "same_day_cutoff_unknown") errors.push("Same-day snapshot cut-off is unknown; manual review required");
    const overlapKey = `${resolvedType}|${row.billNo}|${row.itemCode}|${row.qty}|${row.unit}|${row.barcode}|${row.itemAmount ?? ""}`;
    const duplicateReview = previousKeys.has(row.lineIdentity) || previousKeys.has(overlapKey);
    if (duplicateReview) errors.push("Ambiguous duplicate bill line needs review");
    const replayBlocked = snapshotBoundary === "pre_snapshot" || snapshotBoundary === "same_day_cutoff_unknown";
    const movementPreviewQty = resolvedType === "purchase"
      ? (replayBlocked ? 0 : Number(row.qty))
      : resolvedType === "sales"
        ? ((websiteAlreadyDeducted || physicalAlreadyDeducted || replayBlocked) ? 0 : -Number(row.qty))
        : null;
    return {
      ...row,
      matchStatus: match.matchStatus,
      productId: match.productId || null,
      variantId: match.variantId || null,
      websiteAlreadyDeducted,
      physicalAlreadyDeducted,
      websiteIdentityEstablished,
      websiteOrderId: websiteOrder?.id || null,
      websiteOrderNumber: websiteOrder?.order_number || websiteOrder?.sequential_order_no || "",
      websiteOrderItemRef: "",
      btcReference: "",
      saleSource: resolvedType === "sales"
        ? (websiteOrder && !websiteOrder.ambiguous ? "Website" : "Unverified")
        : "",
      snapshotBoundary,
      replayBlocked,
      physicalLocationAssignment: row.materialCentreStatus === "combined_busy_book_stock"
        ? "requires_separate_evidence"
        : "unmapped",
      duplicateReview,
      reviewStatus: (resolvedType === "sales" && !websiteIdentityEstablished) || match.matchStatus !== "mapped" || duplicateReview || replayBlocked || !String(match.inventoryUom || "").trim()
        ? "manual_review_required"
        : "ready",
      mappedUom: String(match.inventoryUom || "").trim() || null,
      movementPreviewQty: resolvedType === "sales" && (!websiteIdentityEstablished || match.matchStatus !== "mapped" || duplicateReview || replayBlocked)
        ? 0
        : movementPreviewQty,
      stockImpact: stockImpactFor(resolvedType),
      errors,
    };
  });

  if (resolvedType === "sales" && query) {
    const orderItems = await loadWebsiteOrderItems(query, lines.map((line) => line.websiteOrderId));
    const btcRefs = await loadBtcReferences(query);
    for (const line of lines) {
      const item = orderItems.get(`${line.websiteOrderId}|${preserveItemCode(line.itemCode).trim()}`)
        || orderItems.get(`${line.websiteOrderId}|product:${line.productId || ""}`);
      line.websiteOrderItemRef = item?.id ? String(item.id) : "";
      line.btcReference = btcRefs.get(preserveItemCode(line.itemCode).trim()) || "";
    }
  }

  const bills = mapped.bills.map((bill) => ({
    billNo: bill.billNo,
    date: bill.date,
    particulars: bill.particulars,
    materialCentre: bill.materialCentre,
    materialCentreStatus: bill.materialCentreStatus,
    itemCount: bill.itemCount,
    billTotal: bill.billTotal,
    billTotalMissing: bill.billTotalMissing,
    itemAmountSum: bill.lines.reduce((sum, line) => sum + (Number(line.itemAmount) || 0), 0),
    errors: bill.errors,
  }));

  const preview = {
    fileName,
    fileSha256: sha256(buffer),
    importType: resolvedType,
    worksheetName: sheet.name,
    headerRow: Number(headerRow) || 1,
    mapping: suggested,
    syntheticFixture: /synthetic/i.test(fileName),
    postingEnabled: false,
    stockImpact: stockImpactFor(resolvedType),
    billCount: bills.length,
    itemCount: lines.length,
    bills,
    lines,
    unresolvedMaterialCentres: [...new Set(lines.filter((line) => line.materialCentreStatus === "unresolved").map((line) => line.materialCentre))],
    combinedBusyBookStockCentres: [...new Set(lines.filter((line) => line.materialCentreStatus === "combined_busy_book_stock").map((line) => line.materialCentre))],
    snapshotEndDate: resolvedSnapshotEndDate || null,
    snapshotBoundaryCounts: {
      pre_snapshot: lines.filter((line) => line.snapshotBoundary === "pre_snapshot").length,
      same_day_cutoff_unknown: lines.filter((line) => line.snapshotBoundary === "same_day_cutoff_unknown").length,
      post_snapshot: lines.filter((line) => line.snapshotBoundary === "post_snapshot").length,
      unknown: lines.filter((line) => line.snapshotBoundary === "unknown").length,
    },
    validationErrors: lines.flatMap((line) => line.errors.map((message) => ({ rowNumber: line.rowNumber, message }))),
    duplicateReviewCount: lines.filter((line) => line.duplicateReview).length,
    websiteAlreadyDeductedCount: lines.filter((line) => line.websiteAlreadyDeducted).length,
    unmatchedReviewCount: lines.filter((line) => line.reviewStatus === "manual_review_required").length,
    matchingSha256: registerMatchingSha256(lines),
    previewOnly: Boolean(historicalContext) || !ready,
    historicalOverlap: null,
    accountingVouchers: null,
    movementPreview: lines.map((line) => ({
      rowNumber: line.rowNumber,
      itemCode: line.itemCode,
      qty: line.qty,
      unit: line.unit,
      movementPreviewQty: line.movementPreviewQty,
      websiteAlreadyDeducted: line.websiteAlreadyDeducted,
    })),
  };

  if (query && historicalContext) {
    const { inspectHistoricalRegisterOverlap } = await import("./inventory-q5-compat.js");
    preview.historicalOverlap = await inspectHistoricalRegisterOverlap(query, {
      importType: resolvedType,
      fileSha256: preview.fileSha256,
      lineIdentities: lines.map((line) => line.lineIdentity).filter(Boolean),
    });
    preview.accountingVouchers = preview.historicalOverlap.voucherCompatibility;
    if (preview.historicalOverlap.duplicateHash) {
      preview.validationErrors.push({ rowNumber: null, message: "Duplicate register file hash already exists in historical import batches" });
    }
    if (preview.historicalOverlap.overlappingStagedIdentities.length) {
      preview.validationErrors.push({ rowNumber: null, message: "Overlapping historical staged source-row identities require review" });
    }
  }

  if (ready && persist) {
    const previewToken = token();
    const dates = bills.map((bill) => bill.date).filter(Boolean).sort();
    await query(
      `INSERT INTO inventory_import_previews
        (preview_token, import_kind, file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, preview_json, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 2 HOUR))`,
      [
        previewToken,
        `busy_${resolvedType}_register`,
        fileName,
        preview.fileSha256,
        sha256(lines.map((line) => line.lineIdentity || line.rowNumber).join("\n")),
        dates[0] || "1970-01-01",
        JSON.stringify(suggested),
        JSON.stringify(preview),
        adminId,
      ]
    );
    preview.previewToken = previewToken;
  }

  return preview;
}

async function registerSchemaReady(query) {
  try {
    await query("SELECT id FROM inventory_register_batches LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

function batchRef(importType) {
  return `${importType.slice(0, 3).toUpperCase()}-${Date.now()}`;
}

export async function confirmBusyRegisterImport(query, payload = {}) {
  const {
    previewToken,
    fileSha256,
    buffer = null,
    adminId = null,
  } = payload;
  if (!query) {
    const error = new Error("Register staging confirmation requires an isolated database preview");
    error.status = 409;
    throw error;
  }
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const error = new Error("Historical staged register batches stay unposted; confirmation is preview-only");
    error.status = 409;
    throw error;
  }
  if (!(await schemaReady(query)) || !(await registerSchemaReady(query))) {
    const error = new Error("Register staging schema is not installed on this isolated database");
    error.status = 503;
    throw error;
  }
  const previews = await query("SELECT * FROM inventory_import_previews WHERE preview_token = ? LIMIT 1", [previewToken]);
  const previewRow = previews[0];
  if (!previewRow) {
    const error = new Error("Preview token was not found");
    error.status = 404;
    throw error;
  }
  const preview = typeof previewRow.preview_json === "string" ? JSON.parse(previewRow.preview_json) : previewRow.preview_json;
  const uploadedHash = buffer ? sha256(buffer) : String(fileSha256 || "");
  if (!uploadedHash || String(previewRow.file_sha256) !== uploadedHash) {
    const error = new Error("Confirmation file does not match the preview");
    error.status = 409;
    throw error;
  }
  if (!preview.syntheticFixture) {
    const error = new Error("Only synthetic register fixtures can be confirmed into isolated staging tables");
    error.status = 409;
    throw error;
  }
  const importType = preview.importType;
  const existing = await query(
    "SELECT id FROM inventory_register_batches WHERE import_kind = ? AND file_sha256 = ? LIMIT 1",
    [importType, preview.fileSha256]
  );
  if (existing[0]) {
    const error = new Error("This register workbook was already confirmed");
    error.status = 409;
    throw error;
  }
  const identities = (preview.lines || []).map((line) => line.lineIdentity).filter(Boolean);
  const overlapping = identities.length
    ? await query(
      `SELECT line_identity FROM inventory_register_lines
        WHERE import_kind = ? AND line_identity IN (${identities.map(() => "?").join(",")})`,
      [importType, ...identities]
    )
    : [];
  if (overlapping.length) {
    const error = new Error("Overlapping bill lines need review and were not silently deduplicated");
    error.status = 409;
    throw error;
  }

  const dates = (preview.bills || []).map((bill) => bill.date).filter(Boolean).sort();
  const batch = await query(
    `INSERT INTO inventory_register_batches
      (batch_ref, import_kind, file_name, file_sha256, preview_token, date_from, date_to, bill_count, item_count, status, posting_enabled, synthetic_fixture, imported_by, imported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', 0, 1, ?, NOW())`,
    [
      batchRef(importType),
      importType,
      preview.fileName,
      preview.fileSha256,
      previewToken,
      dates[0] || null,
      dates[dates.length - 1] || null,
      preview.billCount,
      preview.itemCount,
      adminId,
    ]
  );
  const billIds = new Map();
  for (const bill of preview.bills || []) {
    const inserted = await query(
      `INSERT INTO inventory_register_bills
        (batch_id, import_kind, bill_no, bill_date, particulars, material_centre, material_centre_status, bill_total, item_count, website_order_id, review_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        batch.insertId,
        importType,
        bill.billNo,
        bill.date || null,
        bill.particulars || null,
        bill.materialCentre || null,
        bill.materialCentreStatus || null,
        bill.billTotal,
        bill.itemCount,
        (preview.lines || []).find((line) => line.billNo === bill.billNo)?.websiteOrderId || null,
        (preview.lines || []).some((line) => line.billNo === bill.billNo && line.reviewStatus === "manual_review_required")
          ? "manual_review_required"
          : "staged",
      ]
    );
    billIds.set(bill.billNo, inserted.insertId);
  }
  for (const line of preview.lines || []) {
    await query(
      `INSERT INTO inventory_register_lines
        (batch_id, bill_id, import_kind, source_row, bill_no, bill_date, item_code, item_details, qty, unit, mapped_uom, barcode, item_amount,
         product_id, variant_id, match_status, website_already_deducted, website_order_id, review_status, movement_preview_qty, line_identity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        batch.insertId,
        billIds.get(line.billNo),
        importType,
        line.rowNumber,
        line.billNo,
        line.date || null,
        line.itemCode,
        line.itemDetails || null,
        line.qty,
        line.unit,
        line.mappedUom || null,
        line.barcode || null,
        line.itemAmount,
        line.productId,
        line.variantId,
        line.matchStatus,
        line.websiteAlreadyDeducted ? 1 : 0,
        line.websiteOrderId,
        line.reviewStatus || "staged",
        line.movementPreviewQty,
        line.lineIdentity,
      ]
    );
  }
  return {
    staged: true,
    postingEnabled: false,
    batchId: batch.insertId,
    importType,
    billCount: preview.billCount,
    itemCount: preview.itemCount,
    stockUnchanged: true,
  };
}

export async function listRegisterHistory(query, filters = {}) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const { listHistoricalRegisterBatches } = await import("./inventory-q5-compat.js");
    return listHistoricalRegisterBatches(query);
  }
  if (!(await registerSchemaReady(query))) {
    const error = new Error("Register staging schema is not installed on this isolated database");
    error.status = 503;
    throw error;
  }
  const clauses = [];
  const values = [];
  if (filters.importType) {
    clauses.push("b.import_kind = ?");
    values.push(filters.importType);
  }
  if (filters.party) {
    clauses.push("bill.particulars LIKE ?");
    values.push(`%${filters.party}%`);
  }
  if (filters.dateFrom) {
    clauses.push("bill.bill_date >= ?");
    values.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    clauses.push("bill.bill_date <= ?");
    values.push(filters.dateTo);
  }
  if (filters.reviewStatus) {
    clauses.push("bill.review_status = ?");
    values.push(filters.reviewStatus);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return query(
    `SELECT b.id AS batch_id, b.batch_ref, b.import_kind, b.file_name, b.imported_at, b.posting_enabled,
            bill.id AS bill_id, bill.bill_no, bill.bill_date, bill.particulars, bill.material_centre,
            bill.material_centre_status, bill.bill_total, bill.item_count, bill.review_status, bill.website_order_id
       FROM inventory_register_batches b
       INNER JOIN inventory_register_bills bill ON bill.batch_id = b.id
       ${where}
       ORDER BY bill.bill_date DESC, bill.id DESC
       LIMIT 300`,
    values
  );
}

export async function loadRegisterPreview(query, previewToken) {
  try {
    const rows = await query("SELECT preview_json FROM inventory_import_previews WHERE preview_token = ? LIMIT 1", [previewToken]);
    if (!rows[0]) {
      const error = new Error("Preview was not found");
      error.status = 404;
      throw error;
    }
    return typeof rows[0].preview_json === "string" ? JSON.parse(rows[0].preview_json) : rows[0].preview_json;
  } catch (error) {
    if (error?.status) throw error;
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) {
      const missing = new Error("Register correction workbook requires the previewed workbook because import previews are not persisted on this schema");
      missing.status = 409;
      throw missing;
    }
    throw error;
  }
}

export async function exportRegisterHistory(query, filters = {}) {
  const history = await listRegisterHistory(query, filters);
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    return {
      history,
      lines: history.map((row) => ({
        bill_no: row.bill_no,
        bill_date: row.bill_date,
        item_code: "",
        qty: null,
        unit: "",
        barcode: "",
        item_amount: null,
        match_status: "historical_unverified",
        review_status: row.status,
        movement_preview_qty: 0,
        website_already_deducted: null,
        import_kind: row.importKind,
        file_sha256: row.fileSha256,
        posting_enabled: 0,
      })),
    };
  }
  const lines = await query(
    `SELECT line.bill_no, line.bill_date, line.item_code, line.qty, line.unit, line.barcode, line.item_amount,
            line.match_status, line.review_status, line.movement_preview_qty, line.website_already_deducted, batch.import_kind
       FROM inventory_register_lines line
       INNER JOIN inventory_register_batches batch ON batch.id = line.batch_id
      WHERE (? IS NULL OR batch.import_kind = ?)
      ORDER BY line.id DESC
      LIMIT 1000`,
    [filters.importType || null, filters.importType || null]
  );
  return { history, lines };
}
