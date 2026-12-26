import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";
import { stageManualBusyCorrectionItems, withInventoryWorkflowLock } from "./busy-correction-approval.service.js";
import { listCountCatalog, saveCountDraft, canApproveCounts } from "./physical-count.service.js";
import { saveStockTransferDraft, previewStockTransfer, saveInventoryAdjustmentDraft, previewInventoryAdjustment, allocateBtcResolution } from "./inventory-movement-workflow.service.js";
import { previewBusyTransactions, stageBusyTransactions } from "./inventory-transaction-workflow.service.js";
import { catalogIdentityKey } from "./catalog-identity-conflicts.js";
import {
  MANUAL_ENTRY_GATES,
  assertDataEntrySection,
  normalizeSection,
  reviewManualEntryRows,
} from "./inventory-manual-entry.js";

const DRAFT_WORKSHEET = "manual_entry_draft";
const MANUAL_BUSY_WORKSHEET = "busy_manual_book_stock";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function parseJson(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function text(value) {
  return String(value ?? "").trim();
}

async function sheetPersistenceReady(query) {
  for (const table of SHEET_PERSISTENCE_TABLES) {
    const rows = await query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    ).catch(() => [{ n: 0 }]);
    if (Number(rows[0]?.n || 0) === 0) return false;
  }
  return true;
}

async function requirePersistence(query) {
  if (!(await sheetPersistenceReady(query))) {
    throw httpError("Manual inventory entry requires the four Google Sheets persistence tables", 409);
  }
}

function draftRef(section, admin) {
  return `MED-${section}-${admin?.id || "anon"}`;
}

async function loadDraftRow(query, section, admin) {
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE sync_ref = ? AND worksheet_key = ? LIMIT 1",
    [draftRef(section, admin), DRAFT_WORKSHEET]
  ).catch(() => []);
  return rows[0] || null;
}

function mapCatalogItem(item) {
  return {
    productId: item.productId,
    variantId: item.variantId,
    itemCode: item.itemCode,
    busyItemCode: item.itemCode,
    barcode: item.barcode || "",
    productName: item.productName,
    variant: item.variant || "",
    inventoryUom: item.inventoryUom || "",
    recordedQty: item.recordedQty,
    recordedLabel: item.recordedLabel,
    hasVariants: Boolean(item.hasVariants),
    catalogIdentity: catalogIdentityKey({
      itemCode: item.itemCode,
      productId: item.productId,
      variantId: item.variantId,
    }),
  };
}

export async function searchInventoryEntryCatalog(query, filters = {}) {
  const section = normalizeSection(filters.section || "shop");
  const bucket = section === "warehouse" ? "warehouse" : "shop";
  const q = text(filters.q);
  const catalog = await listCountCatalog(query, {
    bucket,
    q,
    brandId: filters.brandId,
    categoryId: filters.categoryId,
  });
  let items = (catalog.items || []).map(mapCatalogItem);
  if (q) {
    const maps = await query(
      "SELECT product_id, variant_id, item_code, inventory_uom FROM inventory_item_map WHERE item_code LIKE ?",
      [`%${q}%`]
    ).catch(() => []);
    const seen = new Set(items.map((item) => `${item.productId}:${item.variantId || 0}`));
    for (const mapped of maps) {
      const key = `${Number(mapped.product_id)}:${mapped.variant_id ? Number(mapped.variant_id) : 0}`;
      if (seen.has(key)) {
        items = items.map((item) => (
          `${item.productId}:${item.variantId || 0}` === key
            ? { ...item, busyItemCode: preserveItemCode(mapped.item_code), inventoryUom: item.inventoryUom || mapped.inventory_uom || "" }
            : item
        ));
        continue;
      }
      const extra = await listCountCatalog(query, { bucket, q: "" });
      const match = (extra.items || []).find((item) => (
        Number(item.productId) === Number(mapped.product_id)
        && Number(item.variantId || 0) === Number(mapped.variant_id || 0)
      ));
      if (match) {
        seen.add(key);
        items.push(mapCatalogItem({ ...match, itemCode: match.itemCode || mapped.item_code, inventoryUom: match.inventoryUom || mapped.inventory_uom }));
      }
    }
    const needle = q.toLowerCase();
    items = items.filter((item) => (
      String(item.productName || "").toLowerCase().includes(needle)
      || String(item.itemCode || "").toLowerCase().includes(needle)
      || String(item.busyItemCode || "").toLowerCase().includes(needle)
      || String(item.barcode || "").toLowerCase().includes(needle)
      || String(item.variant || "").toLowerCase().includes(needle)
    ));
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(filters.limit) || 20));
  const start = (page - 1) * limit;
  return {
    section,
    bucket,
    items: items.slice(start, start + limit),
    pagination: { page, limit, total: items.length },
    shopPhysicalFromBusyMinusWarehouse: false,
    assumedFactorOne: false,
  };
}

async function attachCatalogMatches(query, section, rows) {
  const bucket = section === "warehouse" ? "warehouse" : "shop";
  const catalog = await listCountCatalog(query, { bucket });
  const byIdentity = new Map();
  const byCode = new Map();
  for (const item of catalog.items || []) {
    byIdentity.set(`${item.productId}:${item.variantId || 0}`, item);
    const code = preserveItemCode(item.itemCode).trim().toLowerCase();
    const current = byCode.get(code) || [];
    current.push(item);
    byCode.set(code, current);
  }
  const maps = await query("SELECT product_id, variant_id, item_code, inventory_uom FROM inventory_item_map").catch(() => []);
  for (const mapped of maps) {
    const code = preserveItemCode(mapped.item_code).trim().toLowerCase();
    const match = (catalog.items || []).find((item) => (
      Number(item.productId) === Number(mapped.product_id)
      && Number(item.variantId || 0) === Number(mapped.variant_id || 0)
    ));
    if (!match) continue;
    const current = byCode.get(code) || [];
    if (!current.some((item) => item.productId === match.productId && Number(item.variantId || 0) === Number(match.variantId || 0))) {
      current.push({ ...match, inventoryUom: match.inventoryUom || mapped.inventory_uom });
      byCode.set(code, current);
    }
  }
  return (rows || []).map((row) => {
    const identityKey = row.productId ? `${Number(row.productId)}:${row.variantId ? Number(row.variantId) : 0}` : "";
    let match = identityKey ? byIdentity.get(identityKey) : null;
    if (!match) {
      const code = preserveItemCode(row.itemCode || row.busyItemCode || row.sku || "").trim().toLowerCase();
      const matches = code ? (byCode.get(code) || []) : [];
      if (matches.length === 1) match = matches[0];
      if (matches.length > 1) {
        return { ...row, catalogMatch: { matchStatus: "ambiguous" } };
      }
      if (!matches.length && code) {
        return { ...row, catalogMatch: { matchStatus: "unmatched" } };
      }
    }
    if (!match) return { ...row, catalogMatch: row.productId ? { matchStatus: "unmatched" } : null };
    return {
      ...row,
      productId: match.productId,
      variantId: match.variantId,
      itemCode: row.itemCode || match.itemCode,
      productName: row.productName || match.productName,
      previousCount: row.previousCount ?? match.recordedQty,
      catalogMatch: {
        ...match,
        matchStatus: "mapped",
        inventoryUom: match.inventoryUom || "",
        hasVariants: Boolean(match.hasVariants),
      },
    };
  });
}

export async function previewManualEntryBatch(query, payload = {}, admin = null) {
  const section = assertDataEntrySection(payload.section);
  const rows = await attachCatalogMatches(query, section, payload.rows || []);
  const review = reviewManualEntryRows(section, rows, payload.context || payload);
  const extra = {};
  if (section === "transfer" && review.accepted > 0) {
    extra.transferPreview = await previewStockTransfer(query, {
      sourceBucket: payload.context?.sourceBucket || payload.sourceBucket,
      destinationBucket: payload.context?.destinationBucket || payload.destinationBucket,
      transferDate: payload.context?.transferDate || payload.transferDate,
      remarks: payload.context?.remarks || payload.remarks,
      lines: review.rows.filter((row) => row.status === "accepted").map((row) => ({
        productId: row.productId,
        variantId: row.variantId,
        itemCode: row.itemCode,
        quantity: row.quantity,
        uom: row.uom || row.verifiedUom,
      })),
    }).catch((error) => ({ blocked: true, errors: [error.message], lines: [] }));
  }
  if (section === "adjustment") {
    extra.adjustmentPreview = [];
    for (const row of review.rows.filter((item) => item.status === "accepted")) {
      extra.adjustmentPreview.push(await previewInventoryAdjustment(query, {
        productId: row.productId,
        variantId: row.variantId,
        itemCode: row.itemCode,
        reason: row.reason,
        direction: row.direction,
        quantity: row.quantity,
        uom: row.uom || row.verifiedUom,
        evidence: row.evidence,
        adjustmentDate: row.adjustmentDate || payload.context?.adjustmentDate,
        bucket: row.bucket || payload.context?.bucket,
      }).catch((error) => ({ blocked: true, errors: [error.message] })));
    }
  }
  if ((section === "purchase" || section === "sales") && review.accepted > 0) {
    extra.transactionPreview = await previewBusyTransactions(query, {
      source: "manual",
      importType: section,
      transactions: review.rows.filter((row) => row.status === "accepted").map((row, index) => ({
        source: "manual",
        importType: section,
        transactionType: section === "sales" ? "sale" : "purchase",
        itemCode: row.itemCode,
        voucherNo: row.voucherNo,
        voucherLineId: row.voucherLineId || String(index + 1),
        transactionDate: row.voucherDate || payload.context?.voucherDate,
        quantity: row.quantity,
        uom: row.uom || row.verifiedUom,
        particulars: row.party || payload.context?.party,
      })),
    }, admin).catch((error) => ({ blocked: true, errors: [error.message], postingEnabled: false }));
  }
  return {
    ...review,
    ...extra,
    actorId: admin?.id || null,
    draft: true,
    submitted: false,
    approved: false,
    posted: false,
    evidenceOnly: true,
    actualStockPosting: false,
    gates: MANUAL_ENTRY_GATES,
  };
}

export async function saveManualEntryDraft(query, payload = {}, admin = null) {
  const section = assertDataEntrySection(payload.section);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "MED-MUTATE-LOCK", async () => {
    const existing = await loadDraftRow(query, section, admin);
    const expectedVersion = payload.expectedVersion == null ? null : Number(payload.expectedVersion);
    const currentVersion = existing ? Number(parseJson(existing.error_json).version || 1) : 0;
    if (existing && expectedVersion != null && expectedVersion !== currentVersion) {
      throw httpError("This draft changed in another session. Reload before saving.", 409);
    }
    const preview = await previewManualEntryBatch(query, payload, admin);
    const version = currentVersion + 1;
    const body = {
      kind: "manual_entry_draft",
      section,
      version,
      context: payload.context || {},
      rows: payload.rows || [],
      review: {
        accepted: preview.accepted,
        rejected: preview.rejected,
        pending: preview.pending,
      },
      actorId: admin?.id || null,
      actorName: admin?.name || admin?.email || "",
      updatedAt: new Date().toISOString(),
      postingEnabled: false,
      operationalStockChanged: false,
    };
    if (existing) {
      const updated = await query(
        "UPDATE inventory_sheet_sync_history SET row_count = ?, accepted_count = ?, rejected_count = ?, conflict_count = ?, actor_id = ?, error_json = ? WHERE id = ? AND worksheet_key = ?",
        [preview.rows.length, preview.accepted, preview.rejected, preview.pending, admin?.id || null, JSON.stringify(body), existing.id, DRAFT_WORKSHEET]
      );
      if (Number(updated?.affectedRows || 0) !== 1) throw httpError("Draft save conflicted with another update", 409);
      return { id: existing.id, draftRef: existing.sync_ref, ...body, resumed: true };
    }
    const insert = await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'manual-entry', ?, ?, ?, ?, ?, 'manual_draft', 1, ?, ?)`,
      [draftRef(section, admin), DRAFT_WORKSHEET, preview.rows.length, preview.accepted, preview.rejected, preview.pending, admin?.id || null, JSON.stringify(body)]
    );
    return { id: insert.insertId, draftRef: draftRef(section, admin), ...body, resumed: false };
  });
}

export async function loadManualEntryDraft(query, sectionInput, admin = null) {
  const section = assertDataEntrySection(sectionInput);
  await requirePersistence(query);
  const existing = await loadDraftRow(query, section, admin);
  if (!existing) return { section, draft: null, rows: [], version: 0 };
  const payload = parseJson(existing.error_json);
  return {
    section,
    id: existing.id,
    draftRef: existing.sync_ref,
    version: Number(payload.version || 1),
    context: payload.context || {},
    rows: payload.rows || [],
    review: payload.review || {},
    updatedAt: payload.updatedAt || existing.created_at,
    actorName: payload.actorName || "",
  };
}

async function stageManualBusyBookStock(query, preview, payload, admin) {
  const semantic = sha256(JSON.stringify({
    source: "manual_entry",
    snapshotDate: payload.context?.snapshotDate || payload.snapshotDate,
    rows: preview.rows.filter((row) => row.status === "accepted").map((row) => [
      preserveItemCode(row.busyItemCode || row.itemCode),
      row.closingQty,
      row.uom || row.verifiedUom,
    ]),
  }));
  const syncRef = `BMS-${semantic.slice(0, 36)}`;
  const existing = await query(
    "SELECT id, error_json FROM inventory_sheet_sync_history WHERE worksheet_key IN ('busy_verified_snapshot', ?)",
    [MANUAL_BUSY_WORKSHEET]
  ).catch(() => []);
  if (existing.some((row) => row.sync_ref === syncRef || parseJson(row.error_json).semanticSha256 === semantic)) {
    throw httpError("This manual BUSY book-stock batch was already staged", 409);
  }
  const approvedGenuine = existing.find((row) => {
    const body = parseJson(row.error_json);
    return body.kind === "busy_verified_snapshot" && body.genuineWorkbook === true && ["busy_snapshot_approved", "busy_snapshot_staged"].includes(row.status);
  });
  if (approvedGenuine && payload.overwriteAuthoritativeBusy === true) {
    throw httpError("Manual book-stock entry cannot overwrite an authoritative BUSY snapshot", 409);
  }
  const insert = await query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, 'busy-manual-book-stock', ?, ?, ?, ?, ?, 'busy_manual_staged', 1, ?, ?)`,
    [
      syncRef,
      MANUAL_BUSY_WORKSHEET,
      preview.rows.length,
      preview.accepted,
      preview.rejected,
      preview.pending,
      admin?.id || null,
      JSON.stringify({
        kind: "busy_manual_book_stock",
        sourceKind: "manual_entry",
        genuineWorkbook: false,
        authoritativeBusySnapshot: false,
        snapshotDate: payload.context?.snapshotDate || payload.snapshotDate,
        sourceReference: payload.context?.sourceReference || payload.sourceReference,
        semanticSha256: semantic,
        rows: preview.rows,
        postingEnabled: false,
        operationalStockChanged: false,
        websiteStockChanged: false,
        busyPosted: false,
        overwroteAuthoritativeBusy: false,
        audit: [{ action: "stage_manual", actorId: admin?.id || null, at: new Date().toISOString() }],
      }),
    ]
  );
  return {
    id: insert.insertId,
    batchRef: syncRef,
    sourceKind: "manual_entry",
    genuineWorkbook: false,
    authoritativeBusySnapshot: false,
    previewOnly: true,
    postingEnabled: false,
    operationalStockChanged: false,
  };
}

export async function submitManualEntryBatch(query, payload = {}, admin = null) {
  const section = assertDataEntrySection(payload.section);
  if (payload.confirm !== true) throw httpError("Confirmation is required before final submission", 422);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "MED-SUBMIT-LOCK", async () => {
    const requestId = text(payload.clientRequestId);
    if (requestId) {
      const prior = await query(
        "SELECT id, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = 'manual_entry_submit' AND sync_ref = ? LIMIT 1",
        [`MES-${sha256(requestId).slice(0, 36)}`]
      ).catch(() => []);
      if (prior[0]) {
        return { ...parseJson(prior[0].error_json), idempotentReplay: true };
      }
    }
    const preview = await previewManualEntryBatch(query, payload, admin);
    if (preview.rejected > 0) {
      throw httpError("Rejected rows must be corrected before Review & Save All", 422);
    }
    if (preview.accepted < 1) throw httpError("At least one accepted row is required", 422);
    let result;
    if (section === "shop" || section === "warehouse") {
      const session = await saveCountDraft(query, {
        bucket: section,
        countedAt: payload.context?.countDate || payload.countDate || new Date().toISOString(),
        notes: payload.context?.notes || `Manual ${section} count by ${admin?.name || admin?.email || "staff"}`,
        sessionId: payload.context?.sessionId,
        lines: preview.rows.filter((row) => row.status === "accepted").map((row) => ({
          productId: row.productId,
          variantId: row.variantId,
          itemCode: row.itemCode,
          proposedQty: row.newCount ?? row.proposedQty,
          uom: row.uom || row.verifiedUom,
          notes: row.notes || "",
        })),
      }, admin);
      result = {
        kind: "physical_count_draft",
        session,
        submitted: false,
        approved: false,
        posted: false,
        evidenceOnly: true,
        actualStockPosting: false,
      };
    } else if (section === "transfer") {
      if (preview.transferPreview?.blocked) {
        throw httpError(preview.transferPreview.errors?.[0] || preview.transferPreview.lines?.find((line) => line.blocked)?.errors?.[0] || "Transfer preview is blocked", 422);
      }
      const transfer = await saveStockTransferDraft(query, {
        sourceBucket: payload.context?.sourceBucket || payload.sourceBucket,
        destinationBucket: payload.context?.destinationBucket || payload.destinationBucket,
        transferDate: payload.context?.transferDate || payload.transferDate,
        remarks: payload.context?.remarks || payload.remarks,
        lines: preview.rows.filter((row) => row.status === "accepted").map((row) => ({
          productId: row.productId,
          variantId: row.variantId,
          itemCode: row.itemCode,
          quantity: row.quantity,
          uom: row.uom || row.verifiedUom,
        })),
      }, admin);
      result = {
        kind: "stock_transfer_draft",
        transfer,
        posted: false,
        evidenceOnly: true,
        actualStockPosting: false,
        companyStockConserved: preview.transferPreview?.companyStockConserved === true,
      };
    } else if (section === "adjustment") {
      const saved = [];
      for (const row of preview.rows.filter((item) => item.status === "accepted")) {
        saved.push(await saveInventoryAdjustmentDraft(query, {
          productId: row.productId,
          variantId: row.variantId,
          itemCode: row.itemCode,
          reason: row.reason,
          direction: row.direction,
          quantity: row.quantity,
          uom: row.uom || row.verifiedUom,
          evidence: row.evidence,
          adjustmentDate: row.adjustmentDate || payload.context?.adjustmentDate,
          bucket: row.bucket || payload.context?.bucket,
        }, admin));
      }
      result = {
        kind: "inventory_adjustment_draft",
        adjustments: saved,
        posted: false,
        evidenceOnly: true,
        actualStockPosting: false,
      };
    } else if (section === "purchase" || section === "sales") {
      const batch = await stageBusyTransactions(query, {
        source: "manual",
        importType: section,
        transactions: preview.rows.filter((row) => row.status === "accepted").map((row, index) => ({
          source: "manual",
          importType: section,
          transactionType: section === "sales" ? "sale" : "purchase",
          itemCode: row.itemCode,
          voucherNo: row.voucherNo,
          voucherLineId: row.voucherLineId || String(index + 1),
          transactionDate: row.voucherDate || payload.context?.voucherDate,
          quantity: row.quantity,
          uom: row.uom || row.verifiedUom,
          particulars: row.party || payload.context?.party,
        })),
      }, admin);
      result = {
        kind: "manual_register_batch",
        batch,
        posted: false,
        evidenceOnly: true,
        actualStockPosting: false,
      };
    } else if (section === "busy-import") {
      result = await stageManualBusyBookStock(query, preview, payload, admin);
    } else if (section === "busy-correction") {
      result = await stageManualBusyCorrectionItems(query, preview.rows.filter((row) => row.status === "accepted"), admin);
    } else if (section === "btc") {
      if (!canApproveCounts(admin)) throw httpError("BTC allocation requires inventory approval permission", 403);
      const allocated = [];
      const grouped = new Map();
      for (const row of preview.rows.filter((item) => item.status === "accepted")) {
        const list = grouped.get(String(row.caseId)) || [];
        list.push({ reasonCategory: row.reason, quantity: row.quantity, remarks: row.remarks || "" });
        grouped.set(String(row.caseId), list);
      }
      for (const [caseId, allocations] of grouped.entries()) {
        allocated.push(await allocateBtcResolution(query, Number(caseId), admin, allocations));
      }
      result = {
        kind: "btc_allocation",
        cases: allocated,
        posted: false,
        evidenceOnly: true,
        actualStockPosting: false,
      };
    }
    const response = {
      section,
      ...preview,
      result,
      draft: false,
      submitted: true,
      approved: false,
      posted: false,
      evidenceOnly: true,
      actualStockPosting: false,
      operationalStockChanged: false,
      websiteStockChanged: false,
      gates: MANUAL_ENTRY_GATES,
      actorId: admin?.id || null,
      submittedAt: new Date().toISOString(),
    };
    if (requestId) {
      await query(
        `INSERT INTO inventory_sheet_sync_history
          (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
         VALUES (?, 'manual-entry', 'manual_entry_submit', ?, ?, 0, 0, 'manual_submitted', 1, ?, ?)`,
        [`MES-${sha256(requestId).slice(0, 36)}`, preview.rows.length, preview.accepted, admin?.id || null, JSON.stringify(response)]
      ).catch(() => {});
    }
    return response;
  });
}

export { MANUAL_ENTRY_GATES };
