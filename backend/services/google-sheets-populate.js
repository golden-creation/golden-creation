import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { loadUnitConfigContext, uomFromUnitConfigContext } from "./inventory-unit-config.js";
import { loadHistoricalBusyEvidence, listHistoricalBtcRecords } from "./inventory-q5-compat.js";
import { readHistoricalTransferLines } from "./inventory-historical-adapter.js";
import { SHEET_WORKSHEETS } from "./google-sheets-worksheets.js";
import { worksheetRangeTitle } from "./google-sheets-init.js";
import {
  btcCaseIdentity,
  catalogIdentityKey,
  classifyCatalogCollisions,
  quarantineUnresolvedIdentities,
} from "./catalog-identity-conflicts.js";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function blank(value) {
  return value === null || value === undefined || value === "" ? "" : value;
}

function quantityOrBlank(value) {
  if (value === null || value === undefined || value === "") return "";
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : "";
}

function headerIndex(headers, name) {
  return headers.findIndex((header) => header === name);
}

function staffHeaders(worksheet) {
  const labels = {
    counted_quantity: "Counted Quantity",
    uom: "UOM",
    count_date: "Count Date",
    staff_remarks: "Staff Remarks",
    adjustment_request: "Adjustment Request",
  };
  return worksheet.staffInputFields.map((field) => labels[field]).filter(Boolean);
}

function rowIdentity(worksheet, row) {
  if (worksheet.key === "purchase" || worksheet.key === "sales") {
    return [row["Bill Number"], row["Transaction Date"], row["Item Code"]].map((value) => String(value ?? "").trim()).join("|");
  }
  if (worksheet.key === "transfers") {
    return [row["Transfer Ref"], row["Item Code"]].map((value) => String(value ?? "").trim()).join("|");
  }
  if (worksheet.key === "sync_history") {
    return String(row["Sync Ref"] ?? "").trim();
  }
  if (worksheet.key === "btc") {
    return btcCaseIdentity(row) || preserveItemCode(row["Item Code"] ?? "").trim();
  }
  const catalogIdentity = String(row["Catalog Identity"] ?? "").trim();
  if (catalogIdentity) return catalogIdentity;
  return preserveItemCode(row["Item Code"] ?? "").trim();
}

function valuesToRecords(values = []) {
  const headers = (values[0] || []).map((cell) => String(cell ?? "").trim());
  return {
    headers,
    rows: values.slice(1).map((row) => {
      const record = {};
      headers.forEach((header, index) => {
        record[header] = row?.[index] ?? "";
      });
      return record;
    }),
  };
}

function recordsToValues(headers, records) {
  return [
    headers,
    ...records.map((record) => headers.map((header) => record[header] ?? "")),
  ];
}

async function tableExists(query, table) {
  const rows = await query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

async function loadCatalogRows(query) {
  const products = await query(
    `SELECT p.id, p.sku, p.name, p.stock_quantity, p.brand_id, b.name AS brand_name
       FROM products p
       LEFT JOIN brands b ON b.id = p.brand_id
      WHERE p.deleted_at IS NULL
      ORDER BY p.name, p.sku`
  ).catch(() => query("SELECT id, sku, name, stock_quantity FROM products"));
  const variantStockColumn = await query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_variants' AND COLUMN_NAME = 'stock'`
  ).catch(() => [{ n: 0 }]);
  const variants = await query(
    Number(variantStockColumn[0]?.n || 0) > 0
      ? "SELECT id, product_id, sku, stock FROM product_variants"
      : "SELECT id, product_id, sku FROM product_variants"
  ).catch(() => []);
  const variantsByProduct = new Map();
  for (const variant of variants) {
    const list = variantsByProduct.get(Number(variant.product_id)) || [];
    list.push(variant);
    variantsByProduct.set(Number(variant.product_id), list);
  }
  const maps = await query(
    "SELECT item_code, product_id, variant_id, inventory_uom FROM inventory_item_map"
  ).catch(() => []);
  const uomByKey = new Map();
  for (const mapped of maps) {
    const uom = String(mapped.inventory_uom || "").trim();
    if (uom) uomByKey.set(`${Number(mapped.product_id)}:${mapped.variant_id ? Number(mapped.variant_id) : 0}`, uom);
  }
  const detection = await detectInventorySchema(query).catch(() => null);
  const unitContext = detection?.kind === SCHEMA_KIND.HISTORICAL
    ? await loadUnitConfigContext(query).catch(() => null)
    : null;
  const identities = [];
  for (const product of products) {
    const productId = Number(product.id);
    const productVariants = variantsByProduct.get(productId) || [];
    const verifiedUom = uomByKey.get(`${productId}:0`)
      || (unitContext ? uomFromUnitConfigContext(unitContext, productId).uom : "")
      || "";
    if (!productVariants.length) {
      const sku = preserveItemCode(product.sku).trim();
      if (!sku) continue;
      identities.push({
        itemCode: sku,
        productId,
        variantId: null,
        productName: product.name || "",
        brand: product.brand_name || "",
        verifiedUom,
        websiteStock: product.stock_quantity,
        matchKind: "product_sku",
        catalogIdentity: catalogIdentityKey({ itemCode: sku, productId, variantId: null }),
      });
      continue;
    }
    for (const variant of productVariants) {
      const sku = preserveItemCode(variant.sku).trim();
      if (!sku) continue;
      identities.push({
        itemCode: sku,
        productId,
        variantId: Number(variant.id),
        productName: product.name || "",
        brand: product.brand_name || "",
        verifiedUom: uomByKey.get(`${productId}:${Number(variant.id)}`) || verifiedUom,
        websiteStock: variant.stock === undefined ? "" : variant.stock,
        matchKind: "verified_variant_sku",
        productLevelBusy: true,
        catalogIdentity: catalogIdentityKey({ itemCode: sku, productId, variantId: Number(variant.id) }),
      });
    }
  }
  return identities;
}

async function loadBucketQuantities(query, bucket) {
  const recorded = new Map();
  const verified = new Map();
  const variantRecorded = new Map();
  const variantVerified = new Map();
  const stockRows = await query(
    "SELECT product_id, stock_on_hand FROM product_stock_counts WHERE bucket = ?",
    [bucket]
  ).catch(() => []);
  for (const row of stockRows) {
    recorded.set(Number(row.product_id), row.stock_on_hand);
  }
  if (await tableExists(query, "inventory_verified_product_counts")) {
    const rows = await query(
      "SELECT product_id, counted_qty FROM inventory_verified_product_counts WHERE bucket = ? AND verified = 1",
      [bucket]
    ).catch(() => []);
    for (const row of rows) verified.set(Number(row.product_id), row.counted_qty);
  }
  if (await tableExists(query, "inventory_variant_stock_counts")) {
    const rows = await query(
      "SELECT variant_id, stock_on_hand, verified FROM inventory_variant_stock_counts WHERE bucket = ?",
      [bucket]
    ).catch(() => []);
    for (const row of rows) {
      variantRecorded.set(Number(row.variant_id), row.stock_on_hand);
      if (Number(row.verified) === 1) variantVerified.set(Number(row.variant_id), row.stock_on_hand);
    }
  }
  return { recorded, verified, variantRecorded, variantVerified };
}

function identityCount(maps, item) {
  if (item.variantId) {
    return maps.variantVerified.has(item.variantId) ? maps.variantVerified.get(item.variantId) : "";
  }
  return maps.verified.has(item.productId) ? maps.verified.get(item.productId) : "";
}

function identityRecorded(maps, item) {
  if (item.variantId) {
    return maps.variantRecorded.has(item.variantId) ? maps.variantRecorded.get(item.variantId) : "";
  }
  return maps.recorded.has(item.productId) ? maps.recorded.get(item.productId) : "";
}

function identityBusy(busy, item) {
  if (item.productLevelBusy) return null;
  return latestBusyEvidence(busy, item.productId);
}

function latestBusyEvidence(evidence, productId) {
  const rows = evidence?.byProduct?.get(Number(productId)) || [];
  const current = [...rows].reverse().find((row) => !row.excludedFromCurrentStock) || rows[rows.length - 1] || null;
  return current;
}

function mergeStaffValues(worksheet, proposed, existingRows) {
  const existingById = new Map();
  const existingBySku = new Map();
  const skuCounts = new Map();
  for (const row of existingRows) {
    const identity = rowIdentity(worksheet, row);
    if (identity) existingById.set(identity, row);
    const sku = preserveItemCode(row["Item Code"] ?? "").trim();
    if (sku) {
      skuCounts.set(sku, (skuCounts.get(sku) || 0) + 1);
      existingBySku.set(sku, row);
    }
  }
  const staff = staffHeaders(worksheet);
  const merged = proposed.map((record) => {
    const identity = rowIdentity(worksheet, record);
    const sku = preserveItemCode(record["Item Code"] ?? "").trim();
    const previous = existingById.get(identity)
      || (sku && skuCounts.get(sku) === 1 && !record["Catalog Identity"] ? existingBySku.get(sku) : null)
      || (sku && skuCounts.get(sku) === 1 && !String(existingBySku.get(sku)?.["Catalog Identity"] || "").trim()
        ? existingBySku.get(sku)
        : null);
    if (!previous) return record;
    const next = { ...record };
    for (const header of staff) {
      if (previous[header] !== undefined && previous[header] !== null && String(previous[header]).trim() !== "") {
        next[header] = previous[header];
      } else if (header === "Counted Quantity") {
        next[header] = "";
      }
    }
    existingById.delete(identity);
    if (sku) existingBySku.delete(sku);
    return next;
  });
  for (const leftover of existingById.values()) {
    merged.push(leftover);
  }
  return merged;
}

export async function buildSheetPopulationPlan(query) {
  const identities = await loadCatalogRows(query);
  const shop = await loadBucketQuantities(query, "shop");
  const warehouse = await loadBucketQuantities(query, "warehouse");
  const detection = await detectInventorySchema(query).catch(() => null);
  const busy = detection?.kind === SCHEMA_KIND.HISTORICAL
    ? await loadHistoricalBusyEvidence(query).catch(() => ({ byProduct: new Map(), currentBusyStockReadable: false }))
    : { byProduct: new Map(), currentBusyStockReadable: false };
  const btc = await listHistoricalBtcRecords(query).catch(() => ({ records: [] }));
  const transfers = await readHistoricalTransferLines(query).catch(() => ({ lines: [] }));

  const collisions = classifyCatalogCollisions(identities);
  const classifiedIdentities = quarantineUnresolvedIdentities(identities, collisions);
  const populateable = classifiedIdentities.filter((item) => item.populationEligible);
  const quarantinedExclusions = classifiedIdentities.filter((item) => item.genuineDuplicate);
  const busyQuarantined = new Set(collisions.quarantinedSkus || []);

  const itemMaster = populateable.map((item) => {
    const evidence = identityBusy(busy, item);
    const shopCount = identityCount(shop, item);
    const busyQuarantine = busyQuarantined.has(item.itemCode);
    return {
      "Item Code": item.itemCode,
      "Catalog Identity": item.catalogIdentity,
      "Product Name": item.productName,
      Brand: item.brand,
      "Verified UOM": item.verifiedUom,
      "BUSY Book Stock": busyQuarantine ? "" : (evidence ? quantityOrBlank(evidence.baseQuantity) : ""),
      "Website Sellable Stock": quantityOrBlank(item.websiteStock),
      "Approved Physical": quantityOrBlank(shopCount),
      "Verification Status": busyQuarantine
        ? "ambiguous_busy_mapping_quarantined"
        : (item.productLevelBusy
          ? "product_level_busy_unallocated"
          : (evidence
            ? (busy.currentBusyStockReadable ? "current_confirmed" : evidence.coverageStatus || "historical_unverified_coverage")
            : "missing_busy_evidence")),
      "Row Hash": "",
      matchKind: item.matchKind,
    };
  });

  const busyRows = populateable.map((item) => {
    const evidence = identityBusy(busy, item);
    const busyQuarantine = busyQuarantined.has(item.itemCode);
    return {
      "Item Code": item.itemCode,
      "Catalog Identity": item.catalogIdentity,
      "BUSY Quantity": busyQuarantine ? "" : (evidence ? quantityOrBlank(evidence.baseQuantity) : ""),
      UOM: evidence?.originalUnit || item.verifiedUom || "",
      "Snapshot Date": evidence?.cutoff ? String(evidence.cutoff).slice(0, 19).replace("T", " ") : "",
      "Verification Status": busyQuarantine
        ? "ambiguous_busy_mapping_quarantined"
        : (item.productLevelBusy
          ? "product_level_busy_unallocated"
          : (busy.currentBusyStockReadable
            ? "current_confirmed"
            : (evidence ? (evidence.coverageStatus || "historical_unverified_coverage") : "unverified"))),
      "Row Hash": "",
    };
  });

  const shopRows = populateable.map((item) => {
    const shopCount = identityCount(shop, item);
    return {
      "Item Code": item.itemCode,
      "Catalog Identity": item.catalogIdentity,
      "Counted Quantity": quantityOrBlank(shopCount),
      UOM: item.verifiedUom,
      "Count Date": "",
      "Staff Remarks": "",
      "Adjustment Request": "",
      "Verification Status": shopCount === "" ? "not_counted" : "verified",
      "Row Hash": "",
    };
  });

  const warehouseRows = populateable.map((item) => {
    const warehouseCount = identityCount(warehouse, item);
    return {
      "Item Code": item.itemCode,
      "Catalog Identity": item.catalogIdentity,
      "Counted Quantity": quantityOrBlank(warehouseCount),
      UOM: item.verifiedUom,
      "Count Date": "",
      "Staff Remarks": "",
      "Adjustment Request": "",
      "Verification Status": warehouseCount === "" ? "not_counted" : "verified",
      "Recorded Balance": quantityOrBlank(identityRecorded(warehouse, item)),
      "Row Hash": "",
    };
  });

  const summaryRows = populateable.map((item) => {
    const evidence = identityBusy(busy, item);
    const shopCount = identityCount(shop, item);
    const warehouseCount = identityCount(warehouse, item);
    const busyQuarantine = busyQuarantined.has(item.itemCode);
    const missing = shopCount === "" || warehouseCount === "" || ((!evidence && !item.productLevelBusy) || busyQuarantine);
    return {
      "Item Code": item.itemCode,
      "Catalog Identity": item.catalogIdentity,
      "BUSY Book Stock": busyQuarantine ? "" : (evidence ? quantityOrBlank(evidence.baseQuantity) : ""),
      "Shop Physical Stock": quantityOrBlank(shopCount),
      "Warehouse Physical Stock": quantityOrBlank(warehouseCount),
      "Website Sellable Stock": quantityOrBlank(item.websiteStock),
      Reconciliation: missing ? "red" : "unverified",
      "Row Hash": "",
    };
  });

  const btcRows = (btc.records || []).map((row) => ({
    "Case Ref": btcCaseIdentity(row),
    "Item Code": row.item_code || "",
    "Original BTC Quantity": quantityOrBlank(row.original_quantity),
    "Remaining Quantity": quantityOrBlank(row.remaining_quantity),
    "Awaiting BUSY Synchronization": quantityOrBlank(row.awaiting_sync_quantity),
    "Quarantined Quantity": quantityOrBlank(row.quarantined_quantity),
    Reason: row.reason || "",
    "Historical Status": row.status || "",
    "Row Hash": "",
  })).filter((row) => row["Item Code"] && row["Case Ref"]);

  const transferRows = (transfers.lines || []).map((row) => ({
    "Transfer Ref": row.transferId,
    "Item Code": row.sku,
    "From Bucket": "",
    "To Bucket": "",
    Quantity: quantityOrBlank(row.enteredQuantity),
    Status: "historical_unverified_header",
    "Row Hash": "",
  })).filter((row) => row["Item Code"]);

  const worksheets = {
    item_master: itemMaster,
    busy_book_stock: busyRows,
    shop_physical: shopRows,
    warehouse_physical: warehouseRows,
    btc: btcRows,
    purchase: [],
    sales: [],
    transfers: transferRows,
    summary: summaryRows,
    sync_history: [],
  };

  return {
    identities: populateable.length,
    catalogIdentities: classifiedIdentities,
    collisions,
    duplicateCatalogIdentities: collisions.genuineDuplicates,
    parentVariantCollisions: collisions.parentVariantCollisions,
    quarantinedIdentities: collisions.quarantinedSkus,
    genuineDuplicateExclusions: quarantinedExclusions.map((item) => ({
      itemCode: item.itemCode,
      catalogIdentity: item.catalogIdentity,
      productId: item.productId,
      variantId: item.variantId,
      quarantined: true,
      approvedMapping: false,
      reason: "genuine_duplicate_catalog_identity",
    })),
    partialPopulationRequired: quarantinedExclusions.length > 0,
    currentBusyStockReadable: Boolean(busy.currentBusyStockReadable),
    shopPhysicalFromBusyMinusWarehouse: false,
    missingCountsBecomeZero: false,
    fabricatedTransactions: false,
    skuRenames: false,
    productsMerged: false,
    worksheets,
    unsupported: {
      purchase: "Historical purchase register lines lack verified bill identity for sheet population",
      sales: "Historical sales register lines lack verified sale-source identity for sheet population",
    },
  };
}

export function populateHeaders(worksheet) {
  return [...worksheet.headers];
}

export async function previewOrApplySheetPopulation(query, client, { apply = false, partial = false } = {}) {
  const plan = await buildSheetPopulationPlan(query);
  const spreadsheet = await client.getSpreadsheet();
  const titles = SHEET_WORKSHEETS.map((sheet) => sheet.title);
  const batch = await client.batchGet(titles.map((title) => worksheetRangeTitle(title)));
  const existing = {};
  for (const [index, worksheet] of SHEET_WORKSHEETS.entries()) {
    existing[worksheet.key] = valuesToRecords(batch.valueRanges?.[index]?.values || []);
  }
  const conflicts = [];
  for (const worksheet of SHEET_WORKSHEETS) {
    const seen = new Set();
    for (const row of existing[worksheet.key].rows) {
      const identity = rowIdentity(worksheet, row);
      if (!identity) continue;
      if (seen.has(identity)) {
        conflicts.push({
          worksheet: worksheet.key,
          identity,
          error: "Duplicate row identity",
          blocking: true,
        });
      }
      seen.add(identity);
    }
    const proposedSeen = new Set();
    for (const row of plan.worksheets[worksheet.key] || []) {
      const identity = rowIdentity(worksheet, row);
      if (!identity) continue;
      if (proposedSeen.has(identity)) {
        conflicts.push({
          worksheet: worksheet.key,
          identity,
          error: "Duplicate catalog identity",
          quarantined: true,
          approvedMapping: false,
          blocking: true,
        });
      }
      proposedSeen.add(identity);
    }
  }
  const blockingConflicts = conflicts.filter((row) => row.blocking !== false);
  if (apply && blockingConflicts.length) {
    const error = new Error("Resolve duplicate sheet identities before initial population apply");
    error.status = 409;
    throw error;
  }
  if (apply && plan.partialPopulationRequired && partial !== true) {
    const error = new Error("Owner-approved partial population is required while genuine duplicate identities remain quarantined");
    error.status = 409;
    throw error;
  }

  const preview = SHEET_WORKSHEETS.map((worksheet) => {
    const headers = populateHeaders(worksheet);
    const merged = mergeStaffValues(worksheet, plan.worksheets[worksheet.key] || [], existing[worksheet.key].rows);
    const hashed = merged.map((record) => {
      const payload = { ...record };
      delete payload["Row Hash"];
      delete payload.matchKind;
      return { ...record, "Row Hash": sha256(JSON.stringify(payload)) };
    });
    return {
      key: worksheet.key,
      title: worksheet.title,
      headers,
      rowCount: hashed.length,
      preservedStaffRows: hashed.filter((row) => staffHeaders(worksheet).some((header) => String(row[header] ?? "").trim() !== "")).length,
      blankCounts: hashed.filter((row) => worksheet.staffInputFields.includes("counted_quantity") && String(row["Counted Quantity"] ?? "").trim() === "").length,
      records: hashed,
    };
  });

  const { catalogIdentities, ...publicPlan } = plan;
  if (!apply) {
    return {
      ...publicPlan,
      spreadsheetTitle: spreadsheet.properties?.title || "",
      previewOnly: true,
      applied: false,
      liveExecution: false,
      schedulerEnabled: false,
      credentialsExposed: false,
      operationalStockChanged: false,
      staffDataDeleted: false,
      staffDataOverwritten: false,
      worksheets: preview.map(({ records, ...rest }) => rest),
      conflicts,
      blockingConflicts,
      duplicateCatalogIdentities: plan.duplicateCatalogIdentities || [],
      parentVariantCollisions: plan.parentVariantCollisions || [],
      quarantinedIdentities: plan.quarantinedIdentities || [],
      genuineDuplicateExclusions: plan.genuineDuplicateExclusions || [],
      partialPopulation: Boolean(plan.partialPopulationRequired),
    };
  }

  const writes = preview.map((sheet) => ({
    range: `${worksheetRangeTitle(sheet.title)}!A1`,
    values: recordsToValues(sheet.headers, sheet.records),
  }));
  for (let index = 0; index < writes.length; index += 1) {
    await client.batchUpdateValues([writes[index]]);
  }

  if (await tableExists(query, "inventory_sheet_row_versions")) {
    const spreadsheetId = spreadsheet.spreadsheetId || "";
    for (const sheet of preview) {
      for (const record of sheet.records) {
        const identity = rowIdentity(SHEET_WORKSHEETS.find((item) => item.key === sheet.key), record);
        if (!identity) continue;
        await query(
          `INSERT INTO inventory_sheet_row_versions
            (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
           VALUES (?, ?, ?, 1, ?, ?)
           ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
          [spreadsheetId, sheet.key, identity, record["Row Hash"], JSON.stringify(record)]
        );
      }
    }
    for (const exclusion of plan.genuineDuplicateExclusions || []) {
      const identity = exclusion.catalogIdentity || exclusion.itemCode;
      const payload = {
        ...exclusion,
        operationalEligible: false,
        busyPostingBlocked: true,
        websiteStockUpdateBlocked: true,
        approvedMapping: false,
      };
      await query(
        `INSERT INTO inventory_sheet_row_versions
          (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
         VALUES (?, ?, ?, 1, ?, ?)
         ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
        [spreadsheetId, "quarantine_exclusion", identity, sha256(JSON.stringify(payload)), JSON.stringify(payload)]
      );
    }
    for (const group of plan.parentVariantCollisions || []) {
      for (const member of group.members || []) {
        const payload = {
          itemCode: group.identity,
          catalogIdentity: member.catalogIdentity,
          productId: member.productId,
          variantId: member.variantId,
          originalSkuPreserved: true,
          busyMappingQuarantined: true,
          operationalEligible: false,
          approvedMapping: false,
          reason: "parent_variant_sku_collision",
        };
        await query(
          `INSERT INTO inventory_sheet_row_versions
            (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
           VALUES (?, ?, ?, 1, ?, ?)
           ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
          [spreadsheetId, "quarantine_exclusion", member.catalogIdentity, sha256(JSON.stringify(payload)), JSON.stringify(payload)]
        );
      }
    }
  }

  return {
    ...publicPlan,
    spreadsheetTitle: spreadsheet.properties?.title || "",
    previewOnly: false,
    applied: true,
    partialPopulation: Boolean(plan.partialPopulationRequired || partial),
    liveExecution: false,
    schedulerEnabled: false,
    credentialsExposed: false,
    operationalStockChanged: false,
    staffDataDeleted: false,
    staffDataOverwritten: false,
    worksheets: preview.map(({ records, ...rest }) => rest),
    conflicts,
    blockingConflicts,
    duplicateCatalogIdentities: plan.duplicateCatalogIdentities || [],
    parentVariantCollisions: plan.parentVariantCollisions || [],
    quarantinedIdentities: plan.quarantinedIdentities || [],
    genuineDuplicateExclusions: plan.genuineDuplicateExclusions || [],
  };
}
