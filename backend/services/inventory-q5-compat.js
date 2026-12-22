import {
  asRowQuery,
  detectInventorySchema,
  SCHEMA_KIND,
  VERIFIED_ACCOUNTING_VOUCHER_COLUMNS,
  VERIFIED_ACCOUNTING_VOUCHER_LINE_COLUMNS,
  VERIFIED_BTC_COLUMNS,
  VERIFIED_BTC_HISTORY_COLUMNS,
} from "./inventory-schema-compat.js";
import { readHistoricalSnapshotLines, readHistoricalTransferLines } from "./inventory-historical-adapter.js";
import { preserveItemCode } from "./inventory-reconciliation.js";

async function tableColumns(query, table) {
  const rows = await query(
    `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?`,
    [table]
  );
  return new Set(rows.map((row) => String(row.column_name)));
}

async function tableExists(query, table) {
  const rows = await query(
    `SELECT 1 AS present
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
      LIMIT 1`,
    [table]
  );
  return Boolean(rows[0]);
}

function cutoffKey(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return String(value);
}

export function btcQuantityFitsThreeDecimals(value) {
  if (value === null || value === undefined || value === "") return { ok: true, rounded: false };
  const text = String(value).trim();
  const match = text.match(/^-?\d+(?:\.(\d+))?$/);
  if (!match) return { ok: false, rounded: false, reason: "invalid_quantity" };
  const fraction = match[1] || "";
  if (fraction.length > 3 && /[1-9]/.test(fraction.slice(3))) {
    return { ok: false, rounded: false, reason: "btc_precision_would_round" };
  }
  return { ok: true, rounded: false };
}

export async function loadHistoricalLocations(queryLike) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return { detection, locations: [], mainStoreConflict: false };
  }
  const locations = await query(
    "SELECT id, code, name, stock_bucket, website_eligible, status FROM inventory_locations ORDER BY id"
  );
  const mainStore = locations.find((row) => String(row.code) === "MAIN_STORE") || null;
  const mainStoreConflict = Boolean(
    mainStore
    && String(mainStore.stock_bucket) === "shop"
    && Number(mainStore.website_eligible) === 1
  );
  return {
    detection,
    locations,
    mainStore,
    mainStoreConflict,
    reviewRequired: mainStoreConflict,
    remapped: false,
    busyMainStoreMeaning: "combined_shop_and_warehouse",
  };
}

export async function loadHistoricalBusyEvidence(queryLike) {
  const query = asRowQuery(queryLike);
  const historical = await readHistoricalSnapshotLines(query);
  if (historical.detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return { detection: historical.detection, byProduct: new Map(), conflicts: [], integrityExceptions: [] };
  }
  const snapshots = await query(
    `SELECT id, batch_id, effective_cutoff, source_name, status
       FROM busy_stock_snapshots
      ORDER BY id`
  );
  const snapshotById = new Map(snapshots.map((row) => [Number(row.id), row]));
  const lineCounts = new Map();
  for (const line of historical.lines) {
    lineCounts.set(line.snapshotId, (lineCounts.get(line.snapshotId) || 0) + 1);
  }
  const integrityExceptions = snapshots
    .filter((row) => String(row.status) === "Posted" && !lineCounts.get(Number(row.id)))
    .map((row) => ({
      snapshotId: Number(row.id),
      status: row.status,
      lineCount: 0,
      reason: "posted_snapshot_has_zero_lines",
      repaired: false,
    }));

  const eligible = historical.lines.filter((line) => String(snapshotById.get(line.snapshotId)?.status) !== "Superseded");
  const byCutoffProduct = new Map();
  for (const line of eligible) {
    const snapshot = snapshotById.get(line.snapshotId);
    const key = `${cutoffKey(snapshot?.effective_cutoff)}::${line.productId}`;
    const current = byCutoffProduct.get(key) || [];
    current.push({ line, snapshot });
    byCutoffProduct.set(key, current);
  }
  const conflicts = [];
  for (const [key, rows] of byCutoffProduct.entries()) {
    const quantities = [...new Set(rows.map((row) => String(row.line.baseQuantity)))];
    if (rows.length > 1 && quantities.length > 1) {
      conflicts.push({
        key,
        productId: rows[0].line.productId,
        cutoff: rows[0].snapshot?.effective_cutoff || null,
        snapshotIds: rows.map((row) => row.line.snapshotId),
        quantities,
        reason: "same_cutoff_conflicting_records",
      });
    }
  }

  const latestId = snapshots.reduce((max, row) => Math.max(max, Number(row.id)), 0);
  const byProduct = new Map();
  for (const line of historical.lines) {
    const snapshot = snapshotById.get(line.snapshotId);
    const current = byProduct.get(line.productId) || [];
    const superseded = String(snapshot?.status) === "Superseded";
    current.push({
      snapshotId: line.snapshotId,
      status: snapshot?.status || null,
      cutoff: snapshot?.effective_cutoff || null,
      sourceName: snapshot?.source_name || null,
      originalQuantity: line.originalQuantity,
      originalUnit: line.originalUnit,
      factorToBase: line.factorToBase,
      baseQuantity: line.baseQuantity,
      excludedFromCurrentStock: superseded,
      latestSnapshot: line.snapshotId === latestId,
      coverageStatus: superseded
        ? "superseded"
        : line.snapshotId === latestId
          ? "latest_unverified_coverage"
          : "historical_unverified_coverage",
      currentBusyBookStock: null,
    });
    byProduct.set(line.productId, current);
  }
  for (const [productId, rows] of byProduct.entries()) {
    rows.sort((left, right) => Number(left.snapshotId) - Number(right.snapshotId));
    byProduct.set(productId, rows);
  }
  return {
    detection: historical.detection,
    byProduct,
    conflicts,
    integrityExceptions,
    currentBusyStockReadable: false,
    summedHistoricalStock: false,
  };
}

export async function listHistoricalBtcHistory(queryLike, recordId = null) {
  const query = asRowQuery(queryLike);
  if (!(await tableExists(query, "bill_to_cut_history"))) {
    return {
      rows: [],
      preserved: true,
      duplicateLedgerCreated: false,
      lifecycleInferred: false,
      relyOnNullableUnique: false,
    };
  }
  const columns = await tableColumns(query, "bill_to_cut_history");
  const missing = VERIFIED_BTC_HISTORY_COLUMNS.filter((column) => !columns.has(column));
  if (missing.length) {
    return {
      rows: [],
      blocked: true,
      reason: `bill_to_cut_history missing ${missing.join(",")}`,
      preserved: true,
      duplicateLedgerCreated: false,
      lifecycleInferred: false,
      relyOnNullableUnique: false,
    };
  }
  const values = [];
  let where = "";
  if (recordId != null) {
    where = "WHERE record_id = ?";
    values.push(recordId);
  }
  const rows = await query(
    `SELECT id, record_id, action, quantity, suspected_location, add_to_physical_count, busy_reference, notes,
            previous_remaining_quantity, new_remaining_quantity, previous_awaiting_quantity, new_awaiting_quantity,
            performed_by, actor, external_event_key, created_at
       FROM bill_to_cut_history
       ${where}
      ORDER BY record_id, id`,
    values
  );
  const nullableKeys = rows.filter((row) => row.external_event_key == null).length;
  return {
    rows: rows.map((row) => ({
      id: Number(row.id),
      recordId: Number(row.record_id),
      action: row.action,
      quantity: row.quantity,
      suspectedLocation: row.suspected_location,
      addToPhysicalCount: row.add_to_physical_count,
      busyReference: row.busy_reference,
      notes: row.notes,
      previousRemainingQuantity: row.previous_remaining_quantity,
      newRemainingQuantity: row.new_remaining_quantity,
      previousAwaitingQuantity: row.previous_awaiting_quantity,
      newAwaitingQuantity: row.new_awaiting_quantity,
      performedBy: row.performed_by,
      actor: row.actor,
      externalEventKey: row.external_event_key,
      createdAt: row.created_at,
      lifecycleInferred: false,
    })),
    preserved: true,
    duplicateLedgerCreated: false,
    lifecycleInferred: false,
    nullableExternalEventKeys: nullableKeys,
    relyOnNullableUnique: false,
  };
}

export async function listHistoricalBtcRecords(queryLike) {
  const query = asRowQuery(queryLike);
  if (!(await tableExists(query, "bill_to_cut_records"))) {
    return { records: [], preview: [], preserved: true, duplicateLedgerCreated: false };
  }
  const columns = await tableColumns(query, "bill_to_cut_records");
  const missing = VERIFIED_BTC_COLUMNS.filter((column) => !columns.has(column));
  if (missing.length) {
    return {
      records: [],
      preview: [],
      blocked: true,
      reason: `bill_to_cut_records missing ${missing.join(",")}`,
      preserved: true,
      duplicateLedgerCreated: false,
    };
  }
  const idSelect = columns.has("id") ? "btc.id," : "";
  const records = await query(
    `SELECT ${idSelect} btc.product_id, product_row.sku, product_row.name AS product_name, btc.original_quantity, btc.remaining_quantity,
            btc.awaiting_sync_quantity, btc.quarantined_quantity, btc.quarantine_initialized_at,
            btc.suspected_location, btc.reason, btc.status, btc.created_by, btc.created_by_name,
            btc.resolved_at, btc.created_at, btc.updated_at
       FROM bill_to_cut_records btc
       LEFT JOIN products product_row ON product_row.id = btc.product_id
      ORDER BY btc.product_id, btc.created_at`
  );
  const history = await listHistoricalBtcHistory(query);
  return {
    records: records.map((row) => ({
      id: row.id == null ? null : Number(row.id),
      case_ref: row.id == null ? `BTC-HIST-${row.product_id}` : `BTC-HIST-${row.id}`,
      productId: Number(row.product_id),
      item_code: preserveItemCode(row.sku),
      product_name: row.product_name || "",
      original_quantity: row.original_quantity,
      remaining_quantity: row.remaining_quantity,
      awaiting_sync_quantity: row.awaiting_sync_quantity,
      quarantined_quantity: row.quarantined_quantity,
      quarantine_initialized_at: row.quarantine_initialized_at,
      suspected_location: row.suspected_location,
      reason: row.reason,
      status: row.status,
      created_by: row.created_by,
      created_by_name: row.created_by_name,
      resolved_at: row.resolved_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
      busy_qty: null,
      physical_total: null,
      btc_difference: null,
      difference_sign: "unverified",
      lifecycleInferred: false,
      historical: true,
      historyCount: history.rows.filter((item) => Number(item.recordId) === Number(row.id)).length,
    })),
    history: history.rows,
    preserved: true,
    duplicateLedgerCreated: false,
    postingEnabled: false,
    relyOnNullableUnique: false,
  };
}

export async function previewHistoricalBtcDiscrepancies(queryLike, dashboardItems = []) {
  const history = await listHistoricalBtcRecords(queryLike);
  const preview = dashboardItems.map((item) => {
    const sixDecimal = item.websiteSellableStock;
    const precision = btcQuantityFitsThreeDecimals(sixDecimal);
    return {
      itemCode: item.itemCode,
      productId: item.productId,
      busyBookStock: null,
      shopStock: item.shopStock,
      warehouseStock: item.warehouseStock,
      countVerification: item.countVerification,
      previewStatus: "blocked",
      reason: item.countVerification === "Not Counted" || item.shopStock == null
        ? "missing_physical_count"
        : "current_busy_book_stock_unverified",
      supportedAllocations: ["damaged", "untraceable", "shortage", "excess", "bill_to_cut"],
      precisionSafe: precision.ok,
      precisionReason: precision.reason || null,
      rounded: false,
      postingEnabled: false,
    };
  });
  return {
    history: history.records,
    preview,
    preserved: true,
    duplicateLedgerCreated: false,
    postingEnabled: false,
  };
}

async function stagedRowSummary(query) {
  if (!(await tableExists(query, "inventory_staged_rows"))) {
    return { byBatch: new Map(), columns: new Set(), flags: { accountingOnlyObserved: false, includeInWebsiteObserved: false } };
  }
  const columns = await tableColumns(query, "inventory_staged_rows");
  const batchColumn = ["batch_id", "import_batch_id"].find((column) => columns.has(column));
  const byBatch = new Map();
  if (batchColumn) {
    const statusColumn = ["validation_status", "status", "review_status"].find((column) => columns.has(column));
    const rows = await query(
      `SELECT ${batchColumn} AS batch_id, COUNT(*) AS n${statusColumn ? `, ${statusColumn} AS validation_status` : ""}
         FROM inventory_staged_rows
        GROUP BY ${batchColumn}${statusColumn ? `, ${statusColumn}` : ""}`
    );
    for (const row of rows) {
      const current = byBatch.get(Number(row.batch_id)) || { stagedCount: 0, validCount: 0, blockedCount: 0, validationStatuses: [] };
      const count = Number(row.n || 0);
      current.stagedCount += count;
      const status = String(row.validation_status || "").toLowerCase();
      if (status) current.validationStatuses.push(status);
      if (["valid", "accepted", "ok"].includes(status)) current.validCount += count;
      if (["blocked", "invalid", "rejected"].includes(status)) current.blockedCount += count;
      byBatch.set(Number(row.batch_id), current);
    }
  }
  return {
    byBatch,
    columns,
    flags: {
      accountingOnlyObserved: columns.has("accounting_only"),
      includeInWebsiteObserved: columns.has("include_in_website"),
      writeSemanticsVerified: false,
    },
  };
}

export async function listHistoricalRegisterBatches(queryLike) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind !== SCHEMA_KIND.HISTORICAL || !(await tableExists(query, "inventory_import_batches"))) {
    return [];
  }
  const columns = await tableColumns(query, "inventory_import_batches");
  const select = ["id", ...["status", "file_sha256", "file_hash", "source_name", "import_kind", "accounting_only", "include_in_website", "created_at"].filter((column) => columns.has(column))];
  const rows = await query(`SELECT ${select.join(", ")} FROM inventory_import_batches ORDER BY id DESC LIMIT 100`);
  const staged = await stagedRowSummary(query);
  return rows.map((row) => {
    const stagedRow = staged.byBatch.get(Number(row.id)) || { stagedCount: 0, validCount: 0, blockedCount: 0, validationStatuses: [] };
    return {
      id: Number(row.id),
      batch_id: Number(row.id),
      status: row.status || "unverified",
      review_status: row.status || "unverified",
      fileSha256: row.file_sha256 || row.file_hash || null,
      sourceName: row.source_name || null,
      importKind: row.import_kind || null,
      import_kind: row.import_kind || null,
      createdAt: row.created_at || null,
      bill_no: row.source_name || `historical-batch-${row.id}`,
      bill_date: row.created_at || null,
      item_count: stagedRow.stagedCount,
      stagedCount: stagedRow.stagedCount,
      validStagedCount: stagedRow.validCount,
      blockedStagedCount: stagedRow.blockedCount,
      validationStatuses: stagedRow.validationStatuses,
      accountingOnly: columns.has("accounting_only") ? row.accounting_only : null,
      includeInWebsite: columns.has("include_in_website") ? row.include_in_website : null,
      accountingFlagsWriteSemanticsVerified: false,
      stagedFlagColumns: staged.flags,
      postingEnabled: false,
      historical: true,
    };
  });
}

export async function inspectHistoricalRegisterOverlap(queryLike, { importType = "", fileSha256 = "", lineIdentities = [] } = {}) {
  const query = asRowQuery(queryLike);
  const batches = await listHistoricalRegisterBatches(query);
  const duplicateHash = Boolean(fileSha256) && batches.some((row) => row.fileSha256 && row.fileSha256 === fileSha256);
  const overlappingKind = importType
    ? batches.filter((row) => !row.importKind || String(row.importKind) === String(importType) || String(row.importKind).includes(importType))
    : batches;
  const stagedIdentities = [];
  if (await tableExists(query, "inventory_staged_rows")) {
    const columns = await tableColumns(query, "inventory_staged_rows");
    const identityColumn = ["source_row_identity", "line_identity", "source_row_id", "source_row"].find((column) => columns.has(column));
    if (identityColumn && lineIdentities.length) {
      const rows = await query(`SELECT ${identityColumn} AS identity FROM inventory_staged_rows`);
      const existing = new Set(rows.map((row) => String(row.identity)));
      for (const identity of lineIdentities) {
        if (existing.has(String(identity))) stagedIdentities.push(identity);
      }
    }
  }
  const vouchers = await inspectAccountingVoucherCompatibility(query);
  return {
    duplicateHash,
    overlappingBatches: overlappingKind.map((row) => row.id),
    overlappingStagedIdentities: stagedIdentities,
    voucherCompatibility: vouchers,
    postingEnabled: false,
    historicalStagedBatchesPosted: false,
  };
}

export async function inspectAccountingVoucherCompatibility(queryLike) {
  const query = asRowQuery(queryLike);
  const tables = await query(
    `SELECT TABLE_NAME AS name
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN ('accounting_vouchers', 'accounting_voucher_lines')
      ORDER BY TABLE_NAME`
  );
  const names = tables.map((row) => row.name);
  if (!names.includes("accounting_vouchers") || !names.includes("accounting_voucher_lines")) {
    return {
      tables: names,
      compatible: false,
      schemaCompatible: false,
      reason: "accounting_voucher_schema_not_present",
      postingEnabled: false,
      postingSemanticsAssumed: false,
      headers: [],
      lines: [],
      duplicateIdentities: [],
      historyReused: false,
    };
  }
  const headerColumns = await tableColumns(query, "accounting_vouchers");
  const lineColumns = await tableColumns(query, "accounting_voucher_lines");
  const missingHeaders = VERIFIED_ACCOUNTING_VOUCHER_COLUMNS.filter((column) => !headerColumns.has(column));
  const missingLines = VERIFIED_ACCOUNTING_VOUCHER_LINE_COLUMNS.filter((column) => !lineColumns.has(column));
  if (missingHeaders.length || missingLines.length) {
    return {
      tables: names,
      compatible: false,
      schemaCompatible: false,
      reason: `accounting voucher schema missing ${[...missingHeaders, ...missingLines].join(",")}`,
      postingEnabled: false,
      postingSemanticsAssumed: false,
      headers: [],
      lines: [],
      duplicateIdentities: [],
      historyReused: false,
    };
  }
  const headers = await query(
    `SELECT id, company_scope, financial_year, transaction_type, series, voucher_number, source_id,
            voucher_date, party, location_id, amount_total, line_total, bill_total, content_hash, batch_id,
            status, stock_effect_status, original_voucher_id, correction_reason, posted_by, posted_at, reversed_at
       FROM accounting_vouchers
      ORDER BY id`
  );
  const lines = await query(
    `SELECT id, voucher_id, line_no, product_id, external_item_code, item_description, location_id,
            original_quantity, original_unit, factor_to_base, base_quantity, unit_config_version_id,
            item_amount, amount, total, bill_total, stock_effect_status, source_sheet, source_row, raw_json, created_at
       FROM accounting_voucher_lines
      ORDER BY voucher_id, line_no`
  );
  const identities = new Map();
  for (const row of headers) {
    const key = [
      row.company_scope,
      row.financial_year,
      row.transaction_type,
      row.series,
      row.voucher_number,
      row.source_id,
    ].join("::");
    const current = identities.get(key) || [];
    current.push(Number(row.id));
    identities.set(key, current);
  }
  const duplicateIdentities = [...identities.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([identity, ids]) => ({ identity, voucherIds: ids, reviewRequired: true }));
  return {
    tables: names,
    compatible: true,
    schemaCompatible: true,
    reason: "accounting_voucher_schema_verified_read_only",
    postingEnabled: false,
    postingSemanticsAssumed: false,
    stockEffectAssumed: false,
    headers: headers.map((row) => ({
      id: Number(row.id),
      companyScope: row.company_scope,
      financialYear: row.financial_year,
      transactionType: row.transaction_type,
      series: row.series,
      voucherNumber: row.voucher_number,
      sourceId: row.source_id,
      voucherDate: row.voucher_date,
      party: row.party,
      locationId: row.location_id,
      amountTotal: row.amount_total,
      lineTotal: row.line_total,
      billTotal: row.bill_total,
      contentHash: row.content_hash,
      batchId: row.batch_id,
      status: row.status,
      stockEffectStatus: row.stock_effect_status,
      originalVoucherId: row.original_voucher_id,
      correctionReason: row.correction_reason,
      postedBy: row.posted_by,
      postedAt: row.posted_at,
      reversedAt: row.reversed_at,
      postingSemanticsAssumed: false,
    })),
    lines: lines.map((row) => ({
      id: Number(row.id),
      voucherId: Number(row.voucher_id),
      lineNo: Number(row.line_no),
      productId: row.product_id,
      externalItemCode: row.external_item_code,
      itemDescription: row.item_description,
      locationId: row.location_id,
      originalQuantity: row.original_quantity,
      originalUnit: row.original_unit,
      factorToBase: row.factor_to_base,
      baseQuantity: row.base_quantity,
      unitConfigVersionId: row.unit_config_version_id,
      itemAmount: row.item_amount,
      amount: row.amount,
      total: row.total,
      billTotal: row.bill_total,
      stockEffectStatus: row.stock_effect_status,
      sourceSheet: row.source_sheet,
      sourceRow: row.source_row,
      rawJson: row.raw_json,
      createdAt: row.created_at,
      postingSemanticsAssumed: false,
    })),
    duplicateIdentities,
    historyReused: true,
    recordCount: headers.length,
    lineCount: lines.length,
  };
}

export async function inspectMovementIdempotency(queryLike) {
  const query = asRowQuery(queryLike);
  if (!(await tableExists(query, "inventory_stock_movements"))) {
    return { sourceLineIdPresent: false, nullableUniqueUnsafe: false, relyOnNullableUnique: false };
  }
  const columns = await tableColumns(query, "inventory_stock_movements");
  if (!columns.has("source_line_id")) {
    return { sourceLineIdPresent: false, nullableUniqueUnsafe: false, relyOnNullableUnique: false };
  }
  const indexes = await query(
    `SELECT INDEX_NAME AS index_name, NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'inventory_stock_movements'`
  );
  const uniqueOnSource = indexes.some((row) => Number(row.non_unique) === 0 && String(row.column_name) === "source_line_id");
  const nullable = await query(
    `SELECT IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'inventory_stock_movements'
        AND COLUMN_NAME = 'source_line_id'`
  );
  const isNullable = String(nullable[0]?.is_nullable || "").toUpperCase() === "YES";
  return {
    sourceLineIdPresent: true,
    nullable: isNullable,
    uniqueOnSource,
    nullableUniqueUnsafe: uniqueOnSource && isNullable,
    relyOnNullableUnique: false,
  };
}

export async function listHistoricalMovements(queryLike) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind !== SCHEMA_KIND.HISTORICAL || !(await tableExists(query, "inventory_stock_movements"))) {
    return { rows: [], executionEnabled: false };
  }
  const columns = await tableColumns(query, "inventory_stock_movements");
  const select = ["id", ...["product_id", "quantity", "factor_to_base", "reversal_of_id", "reversal_reference", "source_line_id", "created_at", "status"].filter((column) => columns.has(column))];
  const rows = await query(`SELECT ${select.join(", ")} FROM inventory_stock_movements ORDER BY id DESC LIMIT 200`);
  return {
    executionEnabled: false,
    rows: rows.map((row) => ({
      id: row.id,
      productId: row.product_id ?? null,
      quantity: row.quantity ?? null,
      factorToBase: row.factor_to_base ?? null,
      reversalReference: row.reversal_of_id ?? row.reversal_reference ?? null,
      sourceLineId: row.source_line_id ?? null,
      createdAt: row.created_at ?? null,
      status: row.status || "historical_read_only",
    })),
  };
}

export async function listHistoricalTransferHeaders(queryLike) {
  const lines = await readHistoricalTransferLines(queryLike);
  return {
    headerStatusAssumed: false,
    movementSemanticsAssumed: false,
    executionEnabled: false,
    lines: lines.lines,
  };
}
