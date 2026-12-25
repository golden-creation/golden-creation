import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { catalogIdentityKey, loadOperationalQuarantine, normalizeCatalogIdentity } from "./catalog-identity-conflicts.js";
import { canApproveCounts } from "./physical-count.service.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";
import {
  PRESERVED_MISSING_REJECTED_ROW,
  loadClosureReport,
} from "./staff-correction-action-workbook.js";
import {
  extractMentionedSkus,
  readCorrectionWorkbook,
  reviewStaffCorrections,
} from "./busy-staff-correction-review.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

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
  return crypto.createHash("sha256").update(value).digest("hex");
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
    throw httpError("BUSY correction approval requires the four Google Sheets persistence tables", 409);
  }
}

function requireApprover(admin) {
  if (!canApproveCounts(admin)) throw httpError("BUSY correction approval permission is required", 403);
}

async function loadCatalog(query) {
  let products = [];
  try {
    products = await query("SELECT id, sku, name FROM products WHERE deleted_at IS NULL");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  let variants = [];
  try {
    variants = await query("SELECT id, product_id, sku FROM product_variants");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  return { products, variants };
}

const WORKFLOW_LOCK_STALE_MS = 60_000;
const WORKFLOW_LOCK_HEARTBEAT_MS = 10_000;

function workflowLockPayload(lockRef, ownerToken) {
  const now = new Date().toISOString();
  return JSON.stringify({
    kind: "workflow_lock",
    lockRef,
    ownerToken,
    heartbeatAt: now,
    acquiredAt: now,
  });
}

function workflowLockAgeMs(row, meta) {
  if (meta?.heartbeatAt) {
    const stamp = Date.parse(meta.heartbeatAt);
    if (Number.isFinite(stamp)) return Date.now() - stamp;
  }
  const created = row?.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row?.created_at);
  return Number.isFinite(created) ? Date.now() - created : Number.POSITIVE_INFINITY;
}

export async function withInventoryWorkflowLock(query, lockRef, work) {
  const ownerToken = crypto.randomBytes(16).toString("hex");
  const insertLock = () => query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, ?, 'workflow_lock', 0, 0, 0, 0, 'workflow_lock', 1, NULL, ?)`,
    [lockRef, ownerToken, workflowLockPayload(lockRef, ownerToken)]
  );
  try {
    await insertLock();
  } catch (error) {
    if (error?.code !== "ER_DUP_ENTRY" && error?.errno !== 1062) throw error;
    const existingRows = await query(
      "SELECT id, spreadsheet_id, error_json, created_at FROM inventory_sheet_sync_history WHERE sync_ref = ? AND worksheet_key = 'workflow_lock' LIMIT 1",
      [lockRef]
    );
    const existing = existingRows[0];
    if (!existing) {
      try {
        await insertLock();
      } catch (retryError) {
        if (retryError?.code === "ER_DUP_ENTRY" || retryError?.errno === 1062) {
          throw httpError("Another BUSY correction or snapshot action is already running", 409);
        }
        throw retryError;
      }
    } else {
      const meta = parseJson(existing.error_json);
      if (workflowLockAgeMs(existing, meta) < WORKFLOW_LOCK_STALE_MS) {
        throw httpError("Another BUSY correction or snapshot action is already running", 409);
      }
      const claimed = await query(
        `UPDATE inventory_sheet_sync_history
            SET spreadsheet_id = ?, error_json = ?, created_at = CURRENT_TIMESTAMP
          WHERE id = ? AND sync_ref = ? AND worksheet_key = 'workflow_lock'
            AND spreadsheet_id = ?
            AND (
              JSON_UNQUOTE(JSON_EXTRACT(error_json, '$.heartbeatAt')) = ?
              OR (
                JSON_EXTRACT(error_json, '$.heartbeatAt') IS NULL
                AND created_at < DATE_SUB(NOW(), INTERVAL 60 SECOND)
              )
            )`,
        [
          ownerToken,
          workflowLockPayload(lockRef, ownerToken),
          existing.id,
          lockRef,
          existing.spreadsheet_id,
          meta.heartbeatAt || "",
        ]
      );
      if (Number(claimed?.affectedRows || 0) !== 1) {
        throw httpError("Another BUSY correction or snapshot action is already running", 409);
      }
    }
  }
  const heartbeat = setInterval(() => {
    query(
      "UPDATE inventory_sheet_sync_history SET error_json = ? WHERE sync_ref = ? AND worksheet_key = 'workflow_lock' AND spreadsheet_id = ?",
      [workflowLockPayload(lockRef, ownerToken), lockRef, ownerToken]
    ).catch(() => {});
  }, WORKFLOW_LOCK_HEARTBEAT_MS);
  heartbeat.unref?.();
  try {
    return await work();
  } finally {
    clearInterval(heartbeat);
    await query(
      "DELETE FROM inventory_sheet_sync_history WHERE sync_ref = ? AND worksheet_key = 'workflow_lock' AND spreadsheet_id = ?",
      [lockRef, ownerToken]
    ).catch(() => {});
  }
}

function websiteMatches(code, catalog) {
  const identity = normalizeCatalogIdentity(code);
  if (!identity) return { products: [], variants: [] };
  return {
    products: (catalog.products || []).filter((row) => normalizeCatalogIdentity(row.sku) === identity),
    variants: (catalog.variants || []).filter((row) => normalizeCatalogIdentity(row.sku) === identity),
  };
}

function rematchRow(row, catalog) {
  const reviewedItemCode = preserveItemCode(row.reviewedItemCode || row.itemCode || "").trim();
  const mentionedSkus = row.mentionedSkus?.length ? row.mentionedSkus : extractMentionedSkus(row.staffRemarks);
  return {
    ...row,
    reviewedItemCode,
    originalItemCode: preserveItemCode(row.originalItemCode || "").trim(),
    mentionedSkus,
    websiteExactMatch: websiteMatches(reviewedItemCode, catalog),
    mentionedWebsiteMatches: mentionedSkus.map((sku) => ({ sku, ...websiteMatches(sku, catalog) })),
    websiteProductMatches: websiteMatches(reviewedItemCode, catalog).products,
    websiteVariantMatches: websiteMatches(reviewedItemCode, catalog).variants,
  };
}

export function uniqueCatalogMapping(row = {}) {
  const exactProducts = row.websiteExactMatch?.products || row.websiteProductMatches || [];
  const exactVariants = row.websiteExactMatch?.variants || row.websiteVariantMatches || [];
  const mentioned = (row.mentionedWebsiteMatches || []).flatMap((match) => [
    ...(match.products || []).map((item) => ({ ...item, matchKind: "product" })),
    ...(match.variants || []).map((item) => ({ ...item, matchKind: "variant" })),
  ]);
  const exact = [
    ...exactProducts.map((item) => ({ ...item, matchKind: "product" })),
    ...exactVariants.map((item) => ({ ...item, matchKind: "variant" })),
  ];
  const pool = exact.length ? exact : mentioned;
  const identities = [...new Set(pool.map((item) => `${item.matchKind}:${item.id}:${item.sku}`))];
  const chosen = identities.length === 1 ? pool[0] : null;
  return {
    unique: identities.length === 1,
    identityCount: identities.length,
    match: chosen,
    catalogIdentity: chosen
      ? catalogIdentityKey({
        itemCode: chosen.sku,
        productId: chosen.matchKind === "variant" ? chosen.product_id : chosen.id,
        variantId: chosen.matchKind === "variant" ? chosen.id : null,
      })
      : null,
  };
}

const BLOCKING_TAGS = [
  "product_variant_mapping",
  "colour_or_specification_mismatch",
  "multiple_busy_codes_mrp_difference",
  "duplicate_busy_items",
  "corrected_busy_item_code",
  "product_not_created_on_website",
  "unresolved_corrections",
];

export function classifyCorrectionEligibility(row = {}, quarantine = {}) {
  const itemCode = preserveItemCode(row.reviewedItemCode || row.itemCode || row.originalItemCode || "").trim();
  const tags = row.tags || [];
  const mapping = uniqueCatalogMapping(row);
  const quarantined = (quarantine.quarantinedSkus || []).includes(itemCode)
    || (quarantine.genuineDuplicateSkus || []).includes(itemCode)
    || String(row.sourceRow) === String(PRESERVED_MISSING_REJECTED_ROW.sourceRow);
  const reasons = [];
  if (!String(row.staffRemarks || "").trim()) reasons.push("Staff remark is required");
  if (row.primaryClass === "unresolved_corrections" || tags.includes("unresolved_corrections")) {
    reasons.push("Unresolved staff correction");
  }
  if (row.primaryClass === "product_not_created_on_website" || tags.includes("product_not_created_on_website")) {
    reasons.push("Missing website product cannot be created automatically");
  }
  if (tags.includes("product_variant_mapping")) reasons.push("Variant mapping requires individual review");
  if (tags.includes("colour_or_specification_mismatch")) reasons.push("Colour or specification mismatch requires individual review");
  if (tags.includes("multiple_busy_codes_mrp_difference")) reasons.push("Multiple BUSY codes or MRP differences stay unsummed");
  if (tags.includes("duplicate_busy_items")) reasons.push("Duplicate BUSY items stay quarantined until individually resolved");
  const originalItemCode = preserveItemCode(row.originalItemCode || "").trim();
  const correctedCode = Boolean(originalItemCode) && (row.itemCodeChanged || originalItemCode !== itemCode || tags.includes("corrected_busy_item_code"));
  if (correctedCode) {
    reasons.push("Corrected BUSY item code needs individual verification");
  }
  if (row.originalStatus === "ambiguous" || mapping.identityCount > 1) {
    reasons.push("Ambiguous mapping cannot be approved automatically");
  }
  if (!mapping.unique) reasons.push("A unique website SKU mapping is required");
  if (quarantined) reasons.push("Quarantine exclusion remains until individually resolved");
  const bulkEligible = reasons.length === 0
    && mapping.unique
    && !quarantined
    && (row.primaryClass === "existing_website_sku_mapping" || tags.includes("existing_website_sku_mapping"))
    && !correctedCode
    && !BLOCKING_TAGS.filter((tag) => tag !== "corrected_busy_item_code").some((tag) => tags.includes(tag));
  let status = "unresolved";
  if (quarantined) status = "quarantined";
  return {
    itemCode,
    bulkEligible,
    status,
    reasons,
    uniqueMapping: mapping.unique,
    catalogIdentity: mapping.catalogIdentity,
    quarantined,
    productsCreated: false,
    skuChanged: false,
    approvedMapping: false,
  };
}

function classifiedFromReport(report) {
  const rows = [...(report.classifiedRows || [])];
  if (!rows.some((row) => String(row.sourceRow) === "4381")) {
    rows.push({
      sourceRow: PRESERVED_MISSING_REJECTED_ROW.sourceRow,
      reviewedItemCode: PRESERVED_MISSING_REJECTED_ROW.itemCode,
      originalItemCode: PRESERVED_MISSING_REJECTED_ROW.itemCode,
      itemName: PRESERVED_MISSING_REJECTED_ROW.itemName,
      quantity: PRESERVED_MISSING_REJECTED_ROW.quantity,
      uom: PRESERVED_MISSING_REJECTED_ROW.uom,
      staffRemarks: "",
      primaryClass: "unresolved_corrections",
      tags: ["unresolved_corrections"],
      approvedMapping: false,
    });
  }
  return rows;
}

export async function loadCorrectionSource({ buffer = null, reportPath } = {}, query) {
  const catalog = query ? await loadCatalog(query) : { products: [], variants: [] };
  if (buffer) {
    const reviewed = await readCorrectionWorkbook(buffer);
    const reviewedResult = reviewStaffCorrections({ reviewed, catalog });
    const sourceByRow = new Map((reviewed.rows || []).map((row) => [String(row.sourceRow), row]));
    return {
      ...reviewedResult,
      sourceKind: "workbook",
      sourceHash: sha256(buffer),
      classifiedRows: (reviewedResult.classifiedRows || []).map((row) => {
        const source = sourceByRow.get(String(row.sourceRow)) || {};
        const originalItemCode = preserveItemCode(
          row.originalItemCode || source["Original Item Code"] || source["Original BUSY Code"] || ""
        ).trim();
        const reviewedItemCode = preserveItemCode(row.reviewedItemCode || row.itemCode || "").trim();
        const itemCodeChanged = Boolean(originalItemCode) && originalItemCode !== reviewedItemCode;
        const tags = [...(row.tags || [])].filter((tag) => tag !== "corrected_busy_item_code");
        if (itemCodeChanged || /item code mentioned|item code corrected|changed the item code|new item code created|correctd and mentioned/.test(String(row.staffRemarks || "").toLowerCase())) {
          tags.push("corrected_busy_item_code");
        }
        const primaryOrder = [
          "colour_or_specification_mismatch",
          "product_variant_mapping",
          "multiple_busy_codes_mrp_difference",
          "duplicate_busy_items",
          "corrected_busy_item_code",
          "existing_website_sku_mapping",
          "product_not_created_on_website",
          "unresolved_corrections",
        ];
        return rematchRow({
          ...row,
          originalItemCode,
          itemCodeChanged,
          tags,
          primaryClass: primaryOrder.find((name) => tags.includes(name)) || row.primaryClass,
        }, catalog);
      }),
    };
  }
  const resolved = reportPath || path.join(repoRoot, "outputs/step43r6i-staff-correction/closure-report.json");
  if (!fs.existsSync(resolved)) {
    throw httpError("Upload the staff-reviewed BUSY correction workbook. The local closure report is not present.", 422);
  }
  const report = loadClosureReport(resolved);
  return {
    ...report,
    sourceKind: "closure_report",
    sourceHash: sha256(fs.readFileSync(resolved)),
    classifiedRows: classifiedFromReport(report).map((row) => rematchRow(row, catalog)),
  };
}

function summarize(items) {
  return {
    accepted: items.filter((item) => item.status === "accepted").length,
    rejected: items.filter((item) => item.status === "rejected").length,
    unresolved: items.filter((item) => item.status === "unresolved").length,
    quarantined: items.filter((item) => item.status === "quarantined").length,
    approved: items.filter((item) => item.status === "approved").length,
    bulkEligible: items.filter((item) => item.bulkEligible).length,
  };
}

export async function previewBusyCorrectionReview(query, payload = {}, admin = null) {
  await requirePersistence(query);
  const source = await loadCorrectionSource(payload, query);
  const quarantine = await loadOperationalQuarantine(query);
  const items = (source.classifiedRows || []).map((row) => {
    const eligibility = classifyCorrectionEligibility(row, quarantine);
    const status = eligibility.quarantined ? "quarantined" : (eligibility.bulkEligible ? "accepted" : "unresolved");
    return {
      sourceRow: String(row.sourceRow || ""),
      itemCode: eligibility.itemCode,
      originalItemCode: row.originalItemCode || "",
      itemName: row.itemName || "",
      quantity: row.quantity ?? null,
      uom: row.uom || "",
      staffRemarks: row.staffRemarks || "",
      primaryClass: row.primaryClass || "unresolved_corrections",
      tags: row.tags || [],
      mentionedSkus: row.mentionedSkus || [],
      websiteExactMatch: row.websiteExactMatch || { products: [], variants: [] },
      mentionedWebsiteMatches: row.mentionedWebsiteMatches || [],
      itemCodeChanged: Boolean(row.itemCodeChanged),
      ...eligibility,
      status,
      approvedMapping: false,
      productsCreated: false,
      skuChanged: false,
    };
  });
  return {
    previewOnly: true,
    autoApproved: false,
    approvedMappings: 0,
    productsCreated: false,
    skuChanged: false,
    websiteStockChanged: false,
    operationalStockChanged: false,
    busyPosted: false,
    sourceKind: source.sourceKind,
    sourceHash: source.sourceHash,
    workbookAvailable: fs.existsSync(path.join(repoRoot, "outputs/step43r6j-staff-correction/busy-staff-action-workbook.xlsx")),
    actionWorkbook: "outputs/step43r6j-staff-correction/busy-staff-action-workbook.xlsx",
    preservedMissingRejectedRow: PRESERVED_MISSING_REJECTED_ROW,
    summary: summarize(items),
    items,
    actorId: admin?.id || null,
  };
}

async function loadOpenReview(query) {
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE worksheet_key = 'staff_correction' AND status = 'staff_correction_review' ORDER BY id DESC LIMIT 1"
  );
  return rows[0] || null;
}

async function persistReviewItems(query, session, items) {
  for (const item of items) {
    const identity = `corr:${item.sourceRow}:${item.itemCode}`.slice(0, 160);
    await query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES (?, 'staff_correction_review', ?, 1, ?, ?)
       ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
      [session.sync_ref, identity, sha256(JSON.stringify(item)), JSON.stringify(item)]
    );
  }
}

export async function loadCorrectionReview(query, sessionId = null, admin = null) {
  await requirePersistence(query);
  const session = sessionId
    ? (await query("SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key = 'staff_correction' LIMIT 1", [sessionId]))[0]
    : await loadOpenReview(query);
  if (!session) {
    try {
      const preview = await previewBusyCorrectionReview(query, {}, admin);
      return { session: null, items: preview.items, summary: preview.summary, audit: [], previewOnly: true, sourceKind: preview.sourceKind };
    } catch (error) {
      if (error.status === 422) {
        return {
          session: null,
          items: [],
          summary: summarize([]),
          audit: [],
          previewOnly: true,
          uploadRequired: true,
          message: error.message,
        };
      }
      throw error;
    }
  }
  const payload = parseJson(session.error_json);
  const rows = await query(
    "SELECT payload_json FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = 'staff_correction_review' ORDER BY id",
    [session.sync_ref]
  );
  const items = rows.map((row) => parseJson(row.payload_json));
  return {
    session: {
      id: session.id,
      sessionRef: session.sync_ref,
      status: session.status,
      createdAt: session.created_at,
    },
    items,
    summary: summarize(items),
    audit: payload.audit || [],
    previewOnly: false,
    productsCreated: false,
    skuChanged: false,
    websiteStockChanged: false,
    operationalStockChanged: false,
    busyPosted: false,
  };
}

export async function stageBusyCorrectionReview(query, payload = {}, admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "SCR-MUTATE-LOCK", async () => {
    const preview = await previewBusyCorrectionReview(query, payload, admin);
    const syncRef = `SCR-${String(preview.sourceHash).slice(0, 36)}`;
    const existing = await query(
      "SELECT id FROM inventory_sheet_sync_history WHERE sync_ref = ? OR (worksheet_key = 'staff_correction' AND JSON_UNQUOTE(JSON_EXTRACT(error_json, '$.sourceHash')) = ?) LIMIT 1",
      [syncRef, preview.sourceHash]
    ).catch(async () => query(
      "SELECT id, sync_ref, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = 'staff_correction'"
    ));
    const duplicate = Array.isArray(existing) && existing[0]?.error_json
      ? existing.some((row) => row.sync_ref === syncRef || parseJson(row.error_json).sourceHash === preview.sourceHash)
      : Boolean(existing[0]);
    if (duplicate) throw httpError("This staff correction review was already staged", 409);
    let insert;
    try {
      insert = await query(
        `INSERT INTO inventory_sheet_sync_history
          (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
         VALUES (?, 'staff-correction-review', 'staff_correction', ?, ?, ?, ?, 'staff_correction_review', 1, ?, ?)`,
        [
          syncRef,
          preview.items.length,
          preview.summary.accepted,
          preview.summary.unresolved + preview.summary.quarantined,
          preview.summary.unresolved,
          admin?.id || null,
          JSON.stringify({
            kind: "staff_correction_review",
            sourceHash: preview.sourceHash,
            sourceKind: preview.sourceKind,
            summary: preview.summary,
            autoApproved: false,
            productsCreated: false,
            skuChanged: false,
            audit: [{ action: "stage", actorId: admin?.id || null, at: new Date().toISOString() }],
          }),
        ]
      );
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062) {
        throw httpError("This staff correction review was already staged", 409);
      }
      throw error;
    }
    try {
      await persistReviewItems(query, { sync_ref: syncRef }, preview.items);
    } catch (error) {
      await query("DELETE FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = 'staff_correction_review'", [syncRef]).catch(() => {});
      await query("DELETE FROM inventory_sheet_sync_history WHERE id = ? AND sync_ref = ?", [insert.insertId, syncRef]).catch(() => {});
      throw error;
    }
    return loadCorrectionReview(query, insert.insertId, admin);
  });
}

async function updateCorrectionItems(query, session, selected, patch) {
  const current = await loadCorrectionReview(query, session.id);
  const selectedKeys = new Set(selected.map((item) => `${item.sourceRow}:${item.itemCode}`));
  const next = current.items.map((item) => (
    selectedKeys.has(`${item.sourceRow}:${item.itemCode}`) ? { ...item, ...patch, auditEntry: undefined, actorId: undefined } : item
  ));
  await persistReviewItems(query, session, next);
  const payload = parseJson(session.error_json);
  payload.summary = summarize(next);
  payload.audit = [...(payload.audit || []), patch.auditEntry].filter(Boolean);
  const updated = await query(
    "UPDATE inventory_sheet_sync_history SET accepted_count = ?, rejected_count = ?, actor_id = ?, error_json = ? WHERE id = ? AND status = 'staff_correction_review'",
    [payload.summary.approved, payload.summary.rejected, patch.actorId || session.actor_id, JSON.stringify(payload), session.id]
  );
  if (Number(updated?.affectedRows || 0) !== 1) throw httpError("Staff correction review changed during this action", 409);
  return loadCorrectionReview(query, session.id);
}

function selectedItems(review, sourceRows = []) {
  const wanted = new Set(sourceRows.map(String));
  return review.items.filter((item) => wanted.has(String(item.sourceRow)));
}

export async function approveBusyCorrectionItems(query, admin, { sourceRows = [], resolved = false, reason = "" } = {}) {
  requireApprover(admin);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "SCR-MUTATE-LOCK", () => approveBusyCorrectionItemsUnlocked(query, admin, { sourceRows, resolved, reason }));
}

async function approveBusyCorrectionItemsUnlocked(query, admin, { sourceRows = [], resolved = false, reason = "" } = {}) {
  const session = await loadOpenReview(query);
  if (!session) throw httpError("Stage the staff correction review before approval", 409);
  const review = await loadCorrectionReview(query, session.id, admin);
  const selected = selectedItems(review, sourceRows);
  if (!selected.length) throw httpError("Select at least one correction to approve", 422);
  for (const item of selected) {
    if (!item.uniqueMapping || item.reasons?.some((entry) => /Ambiguous/.test(entry))) {
      throw httpError("Ambiguous mappings cannot be approved", 409);
    }
    if (item.quarantined && resolved !== true) {
      throw httpError("Quarantined corrections require individual resolution before approval", 409);
    }
    if (item.quarantined && !String(reason || "").trim()) {
      throw httpError("A resolution reason is required to approve a quarantined correction", 422);
    }
    if (item.primaryClass === "product_not_created_on_website" || item.tags?.includes("product_not_created_on_website")) {
      throw httpError("Missing website products cannot be created or approved as mappings", 409);
    }
    if (item.tags?.includes("multiple_busy_codes_mrp_difference") && resolved !== true) {
      throw httpError("Multiple BUSY codes require individual verification before approval", 409);
    }
    if (item.tags?.includes("duplicate_busy_items") && resolved !== true) {
      throw httpError("Duplicate BUSY items require individual resolution before approval", 409);
    }
  }
  return updateCorrectionItems(query, session, selected, {
    status: "approved",
    approvedMapping: true,
    bulkEligible: false,
    quarantined: false,
    resolutionReason: String(reason || "").trim() || null,
    auditEntry: {
      action: "approve_items",
      actorId: admin?.id || null,
      sourceRows: selected.map((item) => item.sourceRow),
      resolved: resolved === true,
      reason: String(reason || "").trim() || null,
      at: new Date().toISOString(),
    },
    actorId: admin?.id || null,
  });
}

export async function bulkApproveEligibleCorrections(query, admin) {
  requireApprover(admin);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "SCR-MUTATE-LOCK", () => bulkApproveEligibleCorrectionsUnlocked(query, admin));
}

async function bulkApproveEligibleCorrectionsUnlocked(query, admin) {
  const session = await loadOpenReview(query);
  if (!session) throw httpError("Stage the staff correction review before approval", 409);
  const review = await loadCorrectionReview(query, session.id, admin);
  const eligible = review.items.filter((item) => item.bulkEligible && item.status === "accepted" && !item.quarantined && item.uniqueMapping);
  if (!eligible.length) throw httpError("No eligible corrections are available for bulk approval", 422);
  return updateCorrectionItems(query, session, eligible, {
    status: "approved",
    approvedMapping: true,
    bulkEligible: false,
    auditEntry: {
      action: "bulk_approve_eligible",
      actorId: admin?.id || null,
      sourceRows: eligible.map((item) => item.sourceRow),
      at: new Date().toISOString(),
    },
    actorId: admin?.id || null,
  });
}

export async function rejectBusyCorrectionItems(query, admin, { sourceRows = [], reason = "" } = {}) {
  requireApprover(admin);
  if (!String(reason || "").trim()) throw httpError("A rejection or correction reason is required", 422);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "SCR-MUTATE-LOCK", () => rejectBusyCorrectionItemsUnlocked(query, admin, { sourceRows, reason }));
}

async function rejectBusyCorrectionItemsUnlocked(query, admin, { sourceRows = [], reason = "" } = {}) {
  const session = await loadOpenReview(query);
  if (!session) throw httpError("Stage the staff correction review before rejection", 409);
  const review = await loadCorrectionReview(query, session.id, admin);
  const selected = sourceRows.length
    ? selectedItems(review, sourceRows)
    : review.items.filter((item) => item.status !== "approved");
  if (!selected.length) throw httpError("Select at least one correction to reject", 422);
  return updateCorrectionItems(query, session, selected, {
    status: "rejected",
    approvedMapping: false,
    bulkEligible: false,
    rejectionReason: String(reason).trim(),
    auditEntry: {
      action: "reject_items",
      actorId: admin?.id || null,
      sourceRows: selected.map((item) => item.sourceRow),
      reason: String(reason).trim(),
      at: new Date().toISOString(),
    },
    actorId: admin?.id || null,
  });
}

export async function listBusyCorrectionHistory(query) {
  if (!(await sheetPersistenceReady(query))) return [];
  const rows = await query(
    "SELECT id, sync_ref, status, error_json, created_at, actor_id FROM inventory_sheet_sync_history WHERE worksheet_key = 'staff_correction' ORDER BY id DESC LIMIT 50"
  ).catch(() => []);
  return rows.map((row) => ({
    id: row.id,
    sessionRef: row.sync_ref,
    status: row.status,
    createdAt: row.created_at,
    actorId: row.actor_id,
    ...parseJson(row.error_json),
  }));
}

export async function loadApprovedBusyCodeMappings(query) {
  if (!(await sheetPersistenceReady(query))) return new Map();
  const sessions = await query(
    "SELECT sync_ref FROM inventory_sheet_sync_history WHERE worksheet_key = 'staff_correction' AND status = 'staff_correction_review' ORDER BY id ASC"
  ).catch(() => []);
  const mappings = new Map();
  for (const session of sessions) {
    const rows = await query(
      "SELECT payload_json FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = 'staff_correction_review'",
      [session.sync_ref]
    ).catch(() => []);
    for (const row of rows) {
      const item = parseJson(row.payload_json);
      if (item.status === "approved" && item.approvedMapping === true && item.catalogIdentity && item.itemCode) {
        const mapping = {
          catalogIdentity: item.catalogIdentity,
          itemCode: item.itemCode,
          originalItemCode: item.originalItemCode || item.itemCode,
        };
        mappings.set(normalizeCatalogIdentity(item.itemCode), mapping);
        if (item.originalItemCode) mappings.set(normalizeCatalogIdentity(item.originalItemCode), mapping);
      }
    }
  }
  return mappings;
}

export async function stageManualBusyCorrectionItems(query, rows = [], admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "SCR-MUTATE-LOCK", async () => {
    const quarantine = await loadOperationalQuarantine(query);
    const catalog = await loadCatalog(query);
    const incoming = (rows || []).map((row, index) => {
      const rematched = rematchRow({
        sourceRow: `manual-${index + 1}`,
        originalItemCode: preserveItemCode(row.originalItemCode || row.itemCode || "").trim(),
        reviewedItemCode: preserveItemCode(row.reviewedItemCode || row.sku || row.itemCode || "").trim(),
        itemCode: preserveItemCode(row.reviewedItemCode || row.sku || row.itemCode || "").trim(),
        itemName: row.productName || "",
        staffRemarks: String(row.remarks || "").trim(),
        primaryClass: "unresolved_corrections",
        tags: ["unresolved_corrections"],
        itemCodeChanged: preserveItemCode(row.originalItemCode || "").trim() !== preserveItemCode(row.reviewedItemCode || row.sku || "").trim(),
      }, catalog);
      const eligibility = classifyCorrectionEligibility(rematched, quarantine);
      return {
        ...rematched,
        ...eligibility,
        status: eligibility.quarantined ? "quarantined" : "unresolved",
        approvedMapping: false,
        productsCreated: false,
        skuChanged: false,
        sourceKind: "manual_entry",
        bulkEligible: false,
      };
    });
    const open = await loadOpenReview(query);
    if (open) {
      const current = await loadCorrectionReview(query, open.id, admin);
      const merged = [...(current.items || []), ...incoming];
      await persistReviewItems(query, open, merged);
      const payload = parseJson(open.error_json);
      payload.summary = summarize(merged);
      payload.audit = [...(payload.audit || []), { action: "manual_entry_append", actorId: admin?.id || null, at: new Date().toISOString() }];
      const updated = await query(
        "UPDATE inventory_sheet_sync_history SET row_count = ?, accepted_count = ?, rejected_count = ?, actor_id = ?, error_json = ? WHERE id = ? AND status = 'staff_correction_review'",
        [merged.length, payload.summary.approved, payload.summary.rejected, admin?.id || open.actor_id, JSON.stringify(payload), open.id]
      );
      if (Number(updated?.affectedRows || 0) !== 1) throw httpError("Staff correction review changed during this action", 409);
      return {
        ...(await loadCorrectionReview(query, open.id, admin)),
        sourceKind: "manual_entry",
        autoApproved: false,
        posted: false,
        evidenceOnly: true,
      };
    }
    const sourceHash = sha256(JSON.stringify(incoming.map((item) => [item.sourceRow, item.itemCode, item.staffRemarks])));
    const syncRef = `SCR-MAN-${sourceHash.slice(0, 32)}`;
    const insert = await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'staff-correction-review', 'staff_correction', ?, 0, 0, ?, 'staff_correction_review', 1, ?, ?)`,
      [
        syncRef,
        incoming.length,
        incoming.length,
        admin?.id || null,
        JSON.stringify({
          kind: "staff_correction_review",
          sourceHash,
          sourceKind: "manual_entry",
          summary: summarize(incoming),
          autoApproved: false,
          productsCreated: false,
          skuChanged: false,
          audit: [{ action: "manual_stage", actorId: admin?.id || null, at: new Date().toISOString() }],
        }),
      ]
    );
    await persistReviewItems(query, { sync_ref: syncRef }, incoming);
    return {
      ...(await loadCorrectionReview(query, insert.insertId, admin)),
      sourceKind: "manual_entry",
      autoApproved: false,
      posted: false,
      evidenceOnly: true,
    };
  });
}

export function correctionReportRows(review) {
  return (review.items || []).map((item) => ({
    source_row: item.sourceRow,
    item_code: item.itemCode,
    original_item_code: item.originalItemCode,
    item_name: item.itemName,
    status: item.status,
    primary_class: item.primaryClass,
    staff_remarks: item.staffRemarks,
    bulk_eligible: item.bulkEligible ? "yes" : "no",
    approved_mapping: item.approvedMapping ? "yes" : "no",
    reasons: (item.reasons || []).join("; "),
  }));
}
