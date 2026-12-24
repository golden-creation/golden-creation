import ExcelJS from "exceljs";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { detectDuplicateCatalogIdentities, normalizeCatalogIdentity } from "./catalog-identity-conflicts.js";

export const STAFF_CORRECTION_CLASSES = [
  "corrected_busy_item_code",
  "existing_website_sku_mapping",
  "multiple_busy_codes_mrp_difference",
  "duplicate_busy_items",
  "product_not_created_on_website",
  "product_variant_mapping",
  "colour_or_specification_mismatch",
  "unresolved_corrections",
];

function cellText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if (value.text) return String(value.text);
    if (value.result !== undefined && value.result !== null) return String(value.result);
    if (Array.isArray(value.richText)) return value.richText.map((item) => item.text || "").join("");
  }
  return String(value);
}

function remarkText(value) {
  return String(value || "").trim();
}

export function extractMentionedSkus(remark) {
  const text = remarkText(remark);
  const found = [];
  for (const match of text.matchAll(/\bsku\s+([A-Za-z0-9][A-Za-z0-9._-]*)/gi)) {
    found.push(match[1]);
  }
  for (const match of text.matchAll(/\b(\d{3,}[A-Za-z0-9._-]*)\b/g)) {
    if (!found.includes(match[1])) found.push(match[1]);
  }
  return found;
}

export function classifyStaffRemark(remark, row = {}) {
  const text = remarkText(remark).toLowerCase();
  const tags = [];
  if (/colou?r|specification|belongs to color|green of this refill/.test(text)) {
    tags.push("colour_or_specification_mismatch");
  }
  if (/variant|gc0\d|-blue|-1\b|correction done in website/.test(text)) {
    tags.push("product_variant_mapping");
  }
  if (/mrp diff|different mrp|two item code in busy/.test(text)) {
    tags.push("multiple_busy_codes_mrp_difference");
  }
  if (/double item created|duplicate item code/.test(text)) {
    tags.push("duplicate_busy_items");
  }
  if (/item code mentioned|item code corrected|changed the item code|new item code created|correctd and mentioned/.test(text)
    || (String(row.originalItemCode || "").trim() && String(row.originalItemCode) !== String(row.itemCode || ""))) {
    tags.push("corrected_busy_item_code");
  }
  if (/already exist in website|sku match with item code|busy item code and website sku are same|correction done in website/.test(text)) {
    tags.push("existing_website_sku_mapping");
  }
  if (/item not created in website|will not create/.test(text)) {
    tags.push("product_not_created_on_website");
  }
  if (!text || text === "ok no change" || tags.length === 0) {
    tags.push("unresolved_corrections");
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
  const primary = primaryOrder.find((name) => tags.includes(name)) || "unresolved_corrections";
  return {
    primaryClass: primary,
    tags: [...new Set(tags)],
    approvedMapping: false,
    verificationStatus: "pending_staff_review",
  };
}

export async function readCorrectionWorkbook(bufferOrPath) {
  const workbook = new ExcelJS.Workbook();
  if (Buffer.isBuffer(bufferOrPath) || bufferOrPath instanceof Uint8Array) {
    await workbook.xlsx.load(bufferOrPath);
  } else {
    await workbook.xlsx.readFile(bufferOrPath);
  }
  const summarySheet = workbook.getWorksheet("Summary");
  const correctionSheet = workbook.getWorksheet("Correction");
  if (!summarySheet || !correctionSheet) {
    throw new Error("BUSY correction workbook must contain Summary and Correction sheets");
  }
  const summary = {};
  for (let index = 2; index <= summarySheet.rowCount; index += 1) {
    const metric = cellText(summarySheet.getRow(index).getCell(1).value).trim();
    if (metric) summary[metric] = summarySheet.getRow(index).getCell(2).value;
  }
  const headers = [];
  correctionSheet.getRow(1).eachCell((cell, col) => {
    headers[col] = cellText(cell.value).trim();
  });
  const rows = [];
  for (let index = 2; index <= correctionSheet.rowCount; index += 1) {
    const excelRow = correctionSheet.getRow(index);
    const row = { correctionExcelRow: index };
    headers.forEach((header, col) => {
      if (!header) return;
      row[header] = cellText(excelRow.getCell(col).value);
    });
    if (!row.Classification && !row.Row && !row["Item Name"]) continue;
    row.itemCode = preserveItemCode(row["Item Code"]).trim();
    row.sourceRow = String(row.Row || "").trim();
    row.staffRemarks = remarkText(row["Staff remarks"]);
    row.verificationStatus = remarkText(row["Verification status"]) || "pending_staff_review";
    rows.push(row);
  }
  return { summary, rows };
}

export function reconcileCorrectionCounts({ summary = {}, rows = [] } = {}) {
  const rejectedRows = rows.filter((row) => row.Classification === "Rejected");
  const warningRows = rows.filter((row) => row.Classification === "Warning-only");
  const summaryRejected = Number(summary.Rejected);
  const summaryWarning = Number(summary["Warning-only"]);
  return {
    summaryRejected,
    summaryWarningOnly: summaryWarning,
    correctionRejected: rejectedRows.length,
    correctionWarningOnly: warningRows.length,
    correctionRows: rows.length,
    rejectedCountAgrees: summaryRejected === rejectedRows.length,
    warningCountAgrees: summaryWarning === warningRows.length,
    rejectedDiscrepancy: summaryRejected - rejectedRows.length,
  };
}

function indexBySourceRow(rows) {
  const map = new Map();
  for (const row of rows) map.set(String(row.sourceRow || row.rowNumber || row.Row), row);
  return map;
}

function websiteMatches(code, catalog) {
  const identity = normalizeCatalogIdentity(code);
  if (!identity) return { products: [], variants: [] };
  return {
    products: (catalog.products || []).filter((row) => normalizeCatalogIdentity(row.sku) === identity),
    variants: (catalog.variants || []).filter((row) => normalizeCatalogIdentity(row.sku) === identity),
  };
}

function busyMatches(code, busyRows) {
  const identity = normalizeCatalogIdentity(code);
  if (!identity) return [];
  return (busyRows || []).filter((row) => normalizeCatalogIdentity(row.itemCode || row.code) === identity);
}

function nameWithoutTrailingPrice(name) {
  return String(name || "")
    .replace(/\s+\d+(\.\d+)?\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function buildMultiCodeMappingProposals(reviewedRows, busyRows = []) {
  const proposals = [];
  for (const row of reviewedRows) {
    const classified = classifyStaffRemark(row.staffRemarks, row);
    if (!classified.tags.includes("multiple_busy_codes_mrp_difference")
      && !classified.tags.includes("duplicate_busy_items")) {
      continue;
    }
    const websiteSku = extractMentionedSkus(row.staffRemarks)[0] || "";
    const reviewedName = nameWithoutTrailingPrice(row["Item Name"]);
    const reviewedUom = String(row.UOM || "").trim().toLowerCase();
    const relatedBusy = (busyRows || []).filter((busy) => {
      const sameCode = normalizeCatalogIdentity(busy.itemCode || busy.code) === normalizeCatalogIdentity(row.itemCode);
      const sameName = reviewedName && nameWithoutTrailingPrice(busy.itemName || busy.name) === reviewedName;
      const sameUom = !reviewedUom || String(busy.uom || "").trim().toLowerCase() === reviewedUom;
      return sameCode || (sameName && sameUom);
    });
    const codes = [...new Set(relatedBusy.map((busy) => normalizeCatalogIdentity(busy.itemCode || busy.code)).filter(Boolean))];
    proposals.push({
      websiteSku,
      sourceRow: row.sourceRow,
      staffRemark: row.staffRemarks,
      busyCodes: codes.length ? codes : [row.itemCode].filter(Boolean),
      preservedLines: relatedBusy.map((busy) => ({
        sourceRow: busy.rowNumber || busy.row,
        itemCode: normalizeCatalogIdentity(busy.itemCode || busy.code),
        itemName: busy.itemName || busy.name || "",
        quantity: busy.closingQty ?? busy.quantity ?? null,
        uom: busy.uom || "",
        mrp: busy.mrp ?? "",
      })),
      quantitiesSummed: false,
      doubleCountingPrevented: true,
      approvedMapping: false,
      status: "pending_owner_verification",
    });
  }
  return proposals;
}

export function reviewStaffCorrections({
  reviewed,
  originalCorrection = { rows: [] },
  busyRows = [],
  catalog = { products: [], variants: [] },
  populationIdentities = [],
} = {}) {
  const originalByRow = indexBySourceRow(originalCorrection.rows || []);
  const classifiedRows = (reviewed.rows || []).map((row) => {
    const original = originalByRow.get(String(row.sourceRow)) || {};
    const originalItemCode = preserveItemCode(original["Item Code"] ?? original.itemCode ?? "").trim();
    const classification = classifyStaffRemark(row.staffRemarks, { ...row, originalItemCode, itemCode: row.itemCode });
    const mentioned = extractMentionedSkus(row.staffRemarks);
    const correctedBusy = busyMatches(row.itemCode, busyRows);
    const originalBusy = busyMatches(originalItemCode, busyRows);
    const website = websiteMatches(row.itemCode, catalog);
    const mentionedWebsite = mentioned.map((sku) => ({ sku, ...websiteMatches(sku, catalog) }));
    return {
      sourceRow: row.sourceRow,
      classification: row.Classification,
      originalItemCode,
      reviewedItemCode: row.itemCode,
      itemCodeChanged: Boolean(originalItemCode) && originalItemCode !== row.itemCode,
      itemName: row["Item Name"] || "",
      quantity: row["Closing Qty"],
      uom: row.UOM || "",
      originalStatus: row.Status || "",
      staffRemarks: row.staffRemarks,
      verificationStatus: "pending_staff_review",
      approvedMapping: false,
      quarantined: true,
      ...classification,
      mentionedSkus: mentioned,
      originalBusyRows: originalBusy,
      correctedBusyRows: correctedBusy,
      websiteExactMatch: website,
      mentionedWebsiteMatches: mentionedWebsite,
      originalBusyPresent: originalBusy.length > 0,
      correctedCodeInOriginalBusyWorkbook: correctedBusy.length > 0,
    };
  });

  const missingOriginalRows = (originalCorrection.rows || []).filter((row) => (
    !(reviewed.rows || []).some((reviewedRow) => String(reviewedRow.sourceRow) === String(row.sourceRow || row.Row))
  ));
  const counts = reconcileCorrectionCounts(reviewed);
  const classCounts = Object.fromEntries(STAFF_CORRECTION_CLASSES.map((name) => [name, 0]));
  for (const row of classifiedRows) classCounts[row.primaryClass] += 1;

  const populationDuplicates = detectDuplicateCatalogIdentities(populationIdentities);
  const populationIdentitySet = new Set(populationDuplicates.map((group) => group.identity));
  const populationCrossCheck = classifiedRows
    .filter((row) => populationIdentitySet.has(row.reviewedItemCode)
      || populationIdentitySet.has(row.originalItemCode)
      || populationIdentitySet.has(`${row.reviewedItemCode}-C`)
      || populationIdentitySet.has(`${row.originalItemCode}-C`)
      || row.mentionedSkus.some((sku) => populationIdentitySet.has(sku) || populationIdentitySet.has(`${sku}-C`)))
    .map((row) => ({
      sourceRow: row.sourceRow,
      reviewedItemCode: row.reviewedItemCode,
      originalItemCode: row.originalItemCode,
      staffRemarks: row.staffRemarks,
      matchedPopulationIdentities: [...populationIdentitySet].filter((identity) => (
        identity === row.reviewedItemCode
        || identity === row.originalItemCode
        || identity === `${row.reviewedItemCode}-C`
        || identity === `${row.originalItemCode}-C`
        || row.mentionedSkus.includes(identity)
        || row.mentionedSkus.some((sku) => identity === `${sku}-C`)
      )),
      approvedMapping: false,
      quarantined: true,
    }));

  const verifiedCandidates = classifiedRows.filter((row) => (
    row.tags.includes("existing_website_sku_mapping")
    && (row.websiteExactMatch.products.length + row.websiteExactMatch.variants.length === 1
      || row.mentionedWebsiteMatches.some((match) => match.products.length + match.variants.length === 1))
  ));
  const ambiguousMappings = classifiedRows.filter((row) => (
    row.originalStatus === "ambiguous"
    || row.websiteExactMatch.products.length + row.websiteExactMatch.variants.length > 1
    || row.tags.includes("product_variant_mapping")
    || row.tags.includes("colour_or_specification_mismatch")
  ));
  const missingProducts = classifiedRows.filter((row) => row.tags.includes("product_not_created_on_website"));
  const remainingStaffActions = classifiedRows.filter((row) => (
    row.primaryClass === "unresolved_corrections"
    || row.tags.includes("multiple_busy_codes_mrp_difference")
    || row.tags.includes("duplicate_busy_items")
    || row.tags.includes("corrected_busy_item_code")
    || row.itemCodeChanged
  ));

  return {
    counts,
    classCounts,
    remarkCount: classifiedRows.filter((row) => row.staffRemarks).length,
    pendingStaffReview: classifiedRows.every((row) => row.verificationStatus === "pending_staff_review"),
    approvedMappings: 0,
    autoMergedProducts: false,
    skuRenames: false,
    productsCreated: false,
    websiteStockModified: false,
    missingOriginalRows,
    classifiedRows,
    multiCodeProposals: buildMultiCodeMappingProposals(reviewed.rows || [], busyRows),
    populationDuplicates,
    populationCrossCheck,
    closure: {
      verifiedCandidates: verifiedCandidates.map((row) => ({
        sourceRow: row.sourceRow,
        itemCode: row.reviewedItemCode,
        staffRemarks: row.staffRemarks,
        approvedMapping: false,
        status: "candidate_pending_owner_verification",
      })),
      ambiguousMappings: ambiguousMappings.map((row) => ({
        sourceRow: row.sourceRow,
        itemCode: row.reviewedItemCode,
        staffRemarks: row.staffRemarks,
        approvedMapping: false,
      })),
      missingProducts: missingProducts.map((row) => ({
        sourceRow: row.sourceRow,
        itemCode: row.reviewedItemCode,
        itemName: row.itemName,
        staffRemarks: row.staffRemarks,
      })),
      remainingStaffActions: remainingStaffActions.map((row) => ({
        sourceRow: row.sourceRow,
        itemCode: row.reviewedItemCode,
        primaryClass: row.primaryClass,
        staffRemarks: row.staffRemarks,
        action: "Keep quarantined until owner verification",
      })),
    },
  };
}
