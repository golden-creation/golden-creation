/**
 * Official Delhivery finance formats mapped onto the existing finance services.
 * Preview stays read-only. Persistence is gated separately. Amounts stay exactly as the provider issued them.
 */
import crypto from "node:crypto";
import { codReceivable, courierExpense } from "./delhivery-accounts.js";
import { previewCodSettlementImport } from "./delhivery-cod-settlement.js";
import { buildFinanceCategoryReport, previewBankCreditMatch } from "./delhivery-finance-dashboard.js";
import {
  decodeCsvBuffer,
  extractPdfTextItems,
  extractSingleCsvFromZip,
  financeFileError,
  normalizeProviderAwb,
  parseFinanceCsv,
  requireCsvHeaders,
  requireFinanceFile,
  safeFilename,
  unwrapProviderText,
} from "./delhivery-finance-files.js";
import {
  assertHistoricalOrderHold,
  clean,
  describeFinanceImportGates,
  moneyPaise,
  moneyText,
  rupees,
} from "./delhivery-finance-guards.js";
import { invoiceChargeLineIdentity, normalizeInvoiceRow } from "./delhivery-invoice-import.js";
import { assertProtectedReturnMutation } from "./delhivery-return-operations.js";
import {
  parseDelhiveryWalletReportXlsx,
  validateWalletReportStructure,
  validateWalletReportUploadMeta,
} from "./delhivery-wallet-reconciliation.js";

export const OFFICIAL_FINANCE_KINDS = Object.freeze([
  "domestic_invoice",
  "communication_vas",
  "protect_vas",
  "credit_debit_note",
  "cod_remittance",
]);

export const DOMESTIC_REQUIRED_HEADERS = Object.freeze([
  "waybill_num", "serial_number", "order_id", "charge_DL", "charge_RTO", "charge_DTO",
  "gross_amount", "IGST", "CGST", "SGST/UGST", "total_amount",
]);
export const VAS_REQUIRED_HEADERS = Object.freeze([
  "message_id", "waybill_order_id", "channel", "serial_number", "txn_date",
  "gross_amt", "charge_vas", "total_amt", "cgst", "sgst",
]);
export const COD_REQUIRED_HEADERS = Object.freeze([
  "Description", "Payment Mode", "Client", "Pincode", "Amount Payable",
  "City", "Status", "COD Amount", "Waybill Number", "Order Number",
]);

const FREIGHT_COLUMNS = Object.freeze({
  charge_DL: { chargeType: "forward", category: "freight", bucket: "forward" },
  charge_RTO: { chargeType: "rto", category: "rto", bucket: "rto" },
  charge_DTO: { chargeType: "reverse", category: "reverse", bucket: "reverse" },
});
const SURCHARGE_BUCKETS = Object.freeze({
  charge_cod: "codHandling", charge_ccod: "codHandling", charge_fsc: "fuel", charge_fs: "fuel",
  charge_lm: "lastMile", charge_peak: "peak",
});
const COMMUNICATION_CHANNELS = new Set(["whatsapp", "sms"]);
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9&/_-]{2,79}$/;
const MAX_ERRORS = 100;
const VAS_ROW_ROUNDING_PAISE = 1;
const VAS_INVOICE_ROUNDING_CAP_PAISE = 100;

/* ---------------- shared helpers ---------------- */

function safetyFlags() {
  return {
    persistEnabled: false,
    providerFormatVerified: false,
    posted: false,
    changesAccounts: false,
    marksPaid: false,
    providerRequest: false,
    readOnly: true,
    gates: describeFinanceImportGates(),
  };
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/** Exact paise through the shared validator. Empty cells are invalid here. */
export function strictPaise(value) {
  const text = clean(value);
  if (!text || text.length > 13 || moneyText(text) == null) return null;
  return moneyPaise(text);
}

function errorCollector() {
  const errors = [];
  let count = 0;
  return {
    add(code, message, row = null) {
      count += 1;
      if (errors.length < MAX_ERRORS) errors.push({ code, message: row ? `Row ${row}: ${message}` : message, row });
    },
    get count() { return count; },
    list: errors,
  };
}

export function isIsoDate(value) {
  const text = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function isProviderTimestamp(value) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?)?$/.exec(clean(value));
  return Boolean(match && isIsoDate(match[1]));
}

function readText(values, column, errors, line) {
  const result = unwrapProviderText(values[column]);
  if (!result.ok) errors.add(result.code, `${column} contains a formula and was rejected.`, line);
  return result.value;
}

function readMoney(values, column, errors, line) {
  const paise = strictPaise(values[column]);
  if (paise == null) errors.add("amount_invalid", `${column} must be an exact non-negative amount.`, line);
  return paise;
}

function readAwb(values, column, errors, line) {
  const result = normalizeProviderAwb(values[column]);
  if (!result.ok) errors.add(result.code, `${column} is not a valid AWB (${result.code}).`, line);
  return result.value;
}

function readOrderRef(values, column, errors, line) {
  const value = readText(values, column, errors, line);
  if (value.length > 80) {
    errors.add("order_reference_invalid", `${column} is too long.`, line);
    return "";
  }
  return value;
}

export function protectionFor({ awb = "", orderNumber = "", returnRequestId = null } = {}) {
  const hold = assertHistoricalOrderHold({ awb, orderNumber });
  if (!hold.ok) return hold.code;
  const ret = assertProtectedReturnMutation({ awb, orderNumber, returnRequestId });
  return ret.ok ? null : ret.code;
}

/** context.lookup(awbs) returns { available, shipments: { [awb]: {...} } }. */
async function matchAwbs(rows, context) {
  const awbs = [...new Set(rows.map((row) => row.awb).filter(Boolean))];
  let lookup = { available: false, shipments: {} };
  if (typeof context.lookupShipments === "function") {
    lookup = awbs.length ? await context.lookupShipments(awbs) : { available: true, shipments: {} };
  }
  const shipments = lookup.shipments || {};
  const matched = [];
  const unmatched = [];
  const protectedAwbs = [];
  for (const awb of awbs) {
    const shipment = Object.hasOwn(shipments, awb) ? shipments[awb] : null;
    const providerOrders = rows.filter((row) => row.awb === awb).map((row) => row.providerOrderId).filter(Boolean);
    const protection = protectionFor({ awb, orderNumber: shipment?.orderNumber, returnRequestId: shipment?.returnRequestId })
      || providerOrders.map((orderNumber) => protectionFor({ orderNumber })).find(Boolean)
      || null;
    if (protection) protectedAwbs.push({ awb, code: protection });
    (shipment ? matched : unmatched).push(awb);
  }
  const protectionByAwb = new Map(protectedAwbs.map((item) => [item.awb, item.code]));
  for (const row of rows) {
    const shipment = row.awb && Object.hasOwn(shipments, row.awb) ? shipments[row.awb] : null;
    row.matchStatus = shipment ? "matched" : "unmatched";
    row.orderNumber = shipment?.orderNumber || null;
    row.orderId = shipment?.orderId || null;
    row.protection = protectionByAwb.get(row.awb) || null;
    row.reviewOnly = Boolean(row.protection) || !shipment;
  }
  return {
    shipments,
    summary: {
      lookupAvailable: lookup.available === true,
      uniqueAwbs: awbs.length,
      matchedCount: matched.length,
      unmatchedCount: unmatched.length,
      matched,
      unmatched,
      protected: protectedAwbs,
    },
  };
}

async function knownDocuments(context, kind, reference) {
  if (!reference || typeof context.findExisting !== "function") return { checked: false, exists: false };
  return context.findExisting(kind, reference);
}

function finish(kind, files, errors, body) {
  const valid = errors.count === 0;
  return {
    ok: true,
    valid,
    kind,
    files,
    validationErrors: errors.list,
    validationErrorCount: errors.count,
    warnings: [],
    roundingDiscrepancies: [],
    ...body,
    ...safetyFlags(),
  };
}

/* ---------------- PDF document ---------------- */

const MONTHS = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };
const squash = (text) => clean(text).replace(/\s+/g, " ");

function pdfDate(value) {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(clean(value));
  if (!match || !MONTHS[match[2].toUpperCase()]) return null;
  const year = match[3].length === 2 ? `20${match[3]}` : match[3];
  const iso = `${year}-${MONTHS[match[2].toUpperCase()]}-${match[1].padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

function pdfMoney(value) {
  const text = clean(value);
  if (text.includes(",") && !/^(\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d{1,2})?$/.test(text)) return null;
  return strictPaise(text.replace(/,/g, ""));
}

/** Reads only identity, line items and totals. Bank and address text is ignored. */
export async function parseOfficialFinancePdf(buffer) {
  const items = (await extractPdfTextItems(buffer)).map((item) => ({ ...item, text: squash(item.text) }));
  const fail = (code, message) => { throw financeFileError(code, message); };
  if (!items.some((item) => /delhivery/i.test(item.text))) fail("PDF_NOT_DELHIVERY", "PDF is not a Delhivery document.");

  const sameLine = (a, b) => a.page === b.page && Math.abs(a.y - b.y) <= 2.5;
  const rightOf = (label) => items.filter((item) => item !== label && sameLine(item, label) && item.x > label.x)
    .sort((a, b) => a.x - b.x)[0] || null;
  const labelled = (pattern) => {
    for (const item of items) {
      const match = pattern.exec(item.text);
      if (match) return clean(match[1]) || rightOf(item)?.text || "";
    }
    return "";
  };

  const head = items.filter((item) => item.page === 0);
  const title = head.find((item) => /^(tax invoice|tax credit memo|commercial credit note|credit note|credit memo|(tax |commercial )?debit (note|memo))$/i.test(item.text))?.text || "";
  if (/debit/i.test(title) || (!title && head.some((item) => /^debit (note|memo) (number|no)/i.test(item.text)))) {
    fail("DEBIT_NOTE_FORMAT_UNVERIFIED", "Debit note format is not verified. No official Delhivery debit note sample was available.");
  }
  if (!title) fail("PDF_DOCUMENT_UNKNOWN", "PDF is not a recognized Delhivery invoice or credit note.");
  const documentType = /invoice/i.test(title) ? "invoice" : "credit_note";
  const prefix = documentType === "invoice" ? "invoice" : "credit memo";
  const number = labelled(new RegExp(`^${prefix} number\\s*:\\s*(.*)$`, "i"));
  const date = pdfDate(labelled(new RegExp(`^${prefix} date\\s*:\\s*(.*)$`, "i")));
  if (!REFERENCE.test(number)) fail("PDF_NUMBER_MISSING", "PDF document number is missing or invalid.");
  if (!date) fail("PDF_DATE_MISSING", "PDF document date is missing or invalid.");

  const find = (pattern) => items.find((item) => pattern.test(item.text)) || null;
  const itemHead = find(/^item$/i);
  const descHead = find(/^description$/i);
  const hsnHead = find(/^hsn\/sac$/i);
  const costHead = find(/^unit cost$/i);
  const qtyHead = find(/^quantity$/i);
  const totalHead = find(/^line total$/i);
  const subLabel = find(/^sub total$/i);
  if (!itemHead || !descHead || !hsnHead || !costHead || !qtyHead || !totalHead || !subLabel) {
    fail("PDF_LAYOUT_UNSUPPORTED", "PDF line item layout was not recognized.");
  }
  if (subLabel.page !== itemHead.page) fail("PDF_LAYOUT_UNSUPPORTED", "Multi-page line item tables are not supported.");

  const body = items.filter((item) => item.page === itemHead.page && item.y < itemHead.y - 2.5 && item.y > subLabel.y + 2.5)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const anchors = body.filter((item) => item.x >= totalHead.x - 35);
  const lines = anchors.map((anchor, index) => {
    const floor = anchors[index + 1]?.y ?? -Infinity;
    const cell = body.filter((item) => item.y <= anchor.y + 2.5 && item.y > floor + 2.5);
    const join = (from, to) => squash(cell.filter((item) => item.x >= from && item.x < to).map((item) => item.text).join(" "));
    const costFrom = costHead.x - 16;
    const qtyFrom = costHead.x + 36;
    const lineTotal = pdfMoney(anchor.text);
    const unitCost = pdfMoney(join(costFrom, qtyFrom));
    const quantity = join(qtyFrom, totalHead.x - 35);
    if (lineTotal == null || unitCost == null || !/^\d+(\.\d+)?$/.test(quantity)) {
      fail("PDF_LINE_INVALID", "A PDF line item amount could not be read.");
    }
    return {
      item: join(-Infinity, descHead.x - 8),
      description: join(descHead.x - 8, hsnHead.x - 22),
      hsnSac: join(hsnHead.x - 22, costFrom) || null,
      unitCost,
      quantity,
      lineTotal,
    };
  });
  if (!lines.length) fail("PDF_LINE_INVALID", "PDF has no line items.");

  const amountAt = (label) => {
    const value = pdfMoney(rightOf(label)?.text);
    if (value == null) fail("PDF_AMOUNT_INVALID", `PDF amount for "${label.text}" could not be read.`);
    return value;
  };
  const subTotal = amountAt(subLabel);
  const words = find(/^amount\s*\(in words\)/i);
  const totalsBlock = items.filter((item) => item.page === subLabel.page && item.y < subLabel.y - 2.5
    && (!words || words.page !== subLabel.page || item.y > words.y + 2.5) && item.x >= subLabel.x - 60 && item.x < totalHead.x - 35);

  const taxes = { cgst: 0, sgst: 0, igst: 0 };
  const rates = {};
  let total = null;
  let paid = null;
  for (const label of totalsBlock) {
    const tax = /^(CGST|SGST|UTGST|UGST|SGST\/UTGST|SGST\/UGST|IGST)\s*@\s*(\d{1,2}(?:\.\d{1,2})?)\s*%$/i.exec(label.text);
    if (tax) {
      const key = /^(C|I)GST$/i.test(tax[1]) ? tax[1].toLowerCase() : "sgst";
      if (rates[key] != null) fail("PDF_LAYOUT_UNSUPPORTED", "PDF repeats a GST line.");
      rates[key] = Number(tax[2]);
      taxes[key] = amountAt(label);
    } else if (/^total all amount in \(inr\)$/i.test(label.text)) {
      total = amountAt(label);
    } else if (/^paid amount$/i.test(label.text)) {
      paid = amountAt(label);
    } else if (!/^balance amount \(inr\)$/i.test(label.text)) {
      fail("PDF_LAYOUT_UNSUPPORTED", `PDF total line "${label.text.slice(0, 40)}" is not supported.`);
    }
  }
  if (documentType === "invoice" && total == null) fail("PDF_TOTAL_MISSING", "PDF invoice total is missing.");
  const gst = taxes.cgst + taxes.sgst + taxes.igst;
  const source = find(/^AWB\/LRN\s*-/i);
  return {
    documentType,
    title,
    number,
    date,
    lines,
    subTotal,
    ...taxes,
    gst,
    rates,
    total: total ?? subTotal + gst,
    totalStated: total != null,
    paid,
    sourceReference: source ? clean(source.text.replace(/^AWB\/LRN\s*-/i, "")) || null : null,
  };
}

function expectedTax(base, ratePercent) {
  const basisPoints = Math.round(ratePercent * 100);
  return Math.floor((base * basisPoints + 5000) / 10000);
}

function checkPdfArithmetic(doc, errors) {
  const lineSum = doc.lines.reduce((sum, line) => sum + line.lineTotal, 0);
  if (lineSum !== doc.subTotal) errors.add("pdf_subtotal_mismatch", "PDF line totals do not equal the sub total.");
  if (doc.subTotal + doc.gst !== doc.total) errors.add("pdf_total_mismatch", "PDF sub total plus GST does not equal the total.");
  if (doc.igst > 0 && (doc.cgst > 0 || doc.sgst > 0)) errors.add("gst_breakdown_mixed", "PDF mixes IGST with CGST/SGST.");
  if (doc.cgst !== doc.sgst) errors.add("gst_split_mismatch", "PDF CGST and SGST differ.");
  for (const [key, rate] of Object.entries(doc.rates)) {
    if (Math.abs(expectedTax(doc.subTotal, rate) - doc[key]) > 1) {
      errors.add("pdf_gst_rate_mismatch", `PDF ${key.toUpperCase()} does not match the stated ${rate}% rate.`);
    }
  }
}

function classifyPdfInvoice(doc) {
  const text = doc.lines.map((line) => line.item).join(" ");
  if (/protect/i.test(text)) return "protect_vas";
  if (/whatsapp|sms|waybill journey/i.test(text)) return "communication_vas";
  if (/freight/i.test(text)) return "domestic_invoice";
  return "unknown";
}

function publicPdf(doc) {
  if (!doc) return null;
  return {
    title: doc.title,
    number: doc.number,
    date: doc.date,
    lines: doc.lines.map((line) => ({ ...line, unitCost: rupees(line.unitCost), lineTotal: rupees(line.lineTotal) })),
    taxable: rupees(doc.subTotal),
    cgst: rupees(doc.cgst),
    sgst: rupees(doc.sgst),
    igst: rupees(doc.igst),
    gst: rupees(doc.gst),
    gstRates: doc.rates,
    total: rupees(doc.total),
    totalStated: doc.totalStated,
    providerPaid: doc.paid == null ? null : rupees(doc.paid),
    sourceReference: doc.sourceReference,
  };
}

/* ---------------- invoices ---------------- */

async function readInvoiceFiles(kind, files) {
  const csv = requireFinanceFile(files.csv, [".csv"], "Invoice CSV");
  const pdf = files.pdf ? requireFinanceFile(files.pdf, [".pdf"], "Invoice PDF") : null;
  const table = parseFinanceCsv(csv.buffer);
  const doc = pdf ? await parseOfficialFinancePdf(pdf.buffer) : null;
  if (doc) {
    if (doc.documentType !== "invoice") throw financeFileError("PDF_WRONG_DOCUMENT", "The PDF is a credit note, not an invoice.");
    const actual = classifyPdfInvoice(doc);
    if (actual !== kind) throw financeFileError("PDF_WRONG_DOCUMENT", `The PDF does not match this preview type (detected: ${actual.replace(/_/g, " ")}).`);
  }
  return {
    table,
    doc,
    meta: {
      csv: csv.name,
      pdf: pdf?.name || null,
      csvSha256: sha256(csv.buffer),
      pdfSha256: pdf ? sha256(pdf.buffer) : null,
    },
  };
}

function readInvoiceRef(values, errors, line, state) {
  const ref = readText(values, "serial_number", errors, line);
  if (!REFERENCE.test(ref)) {
    errors.add("invoice_reference_invalid", "serial_number is missing or invalid.", line);
    return ref;
  }
  if (!state.ref) state.ref = ref;
  else if (state.ref !== ref) errors.add("mixed_invoice_references", "CSV contains more than one invoice number.", line);
  return ref;
}

/** Runs the existing strict GST validator on provider amounts. */
function checkSharedGst({ ref, chargeType, awb, taxable, cgst, sgst, igst }, errors, line) {
  const shared = normalizeInvoiceRow({
    invoiceReference: ref || "UNKNOWN",
    chargeType,
    awbNumber: awb,
    amount: rupees(taxable),
    gst: rupees(cgst + sgst + igst),
    cgst: rupees(cgst),
    sgst: rupees(sgst),
    igst: rupees(igst),
  });
  if (!shared.ok) for (const code of shared.problems) errors.add(code, `GST validation failed (${code}).`, line);
  if (cgst !== sgst) errors.add("gst_split_mismatch", "CGST and SGST differ.", line);
}

function checkRowRates(doc, row, errors, line) {
  if (!doc) return;
  for (const key of ["cgst", "sgst", "igst"]) {
    const expected = doc.rates[key] == null ? 0 : expectedTax(row.taxable, doc.rates[key]);
    if (Math.abs(expected - row[key]) > 1) {
      errors.add("gst_rate_mismatch", `${key.toUpperCase()} does not match the PDF GST rate.`, line);
    }
  }
}

function discrepancy(scope, field, left, right, leftLabel, rightLabel, extra = {}) {
  return {
    scope,
    field,
    [leftLabel]: rupees(left),
    [rightLabel]: rupees(right),
    expected: rupees(left),
    actual: rupees(right),
    difference: rupees(left - right),
    ...extra,
  };
}

/**
 * Taxable value must always match exactly. Only VAS tax and total differences
 * inside a per-row rounding bound are recorded; everything else is an error.
 */
function reconcileInvoice(doc, sums, rowCount, { allowRounding, errors, rounding }) {
  if (!doc) return { status: "pdf_missing", allowance: "0.00" };
  checkPdfArithmetic(doc, errors);
  const allowance = allowRounding ? Math.min(VAS_INVOICE_ROUNDING_CAP_PAISE, Math.ceil(rowCount / 2) + 1) : 0;
  let mismatch = false;
  let rounded = false;
  const compare = (field, pdfValue, csvValue, limit) => {
    const diff = Math.abs(pdfValue - csvValue);
    if (!diff) return;
    if (diff <= limit) {
      rounded = true;
      rounding.push(discrepancy("invoice", field, pdfValue, csvValue, "pdfAmount", "csvAmount"));
      return;
    }
    mismatch = true;
    errors.add(`invoice_${field}_mismatch`, `PDF ${field} ${rupees(pdfValue)} does not match CSV ${field} ${rupees(csvValue)}.`);
  };
  compare("taxable", doc.subTotal, sums.taxable, 0);
  const taxLimit = mismatch ? 0 : allowance;
  compare("cgst", doc.cgst, sums.cgst, taxLimit);
  compare("sgst", doc.sgst, sums.sgst, taxLimit);
  compare("igst", doc.igst, sums.igst, taxLimit);
  compare("total", doc.total, sums.total, taxLimit * 2);
  return {
    status: mismatch ? "mismatch" : rounded ? "reconciled_with_rounding" : "reconciled",
    allowance: rupees(taxLimit),
    totalDifference: rupees(doc.total - sums.total),
    differences: {
      ...Object.fromEntries(Object.keys(sums).map((key) => [key, rupees((key === "taxable" ? doc.subTotal : doc[key]) - sums[key])])),
      gst: rupees(doc.gst - (sums.cgst + sums.sgst + sums.igst)),
    },
  };
}

function emptySums() {
  return { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
}

function addSums(sums, row) {
  for (const key of Object.keys(sums)) sums[key] += row[key];
}

function publicSums(sums) {
  return {
    taxable: rupees(sums.taxable),
    cgst: rupees(sums.cgst),
    sgst: rupees(sums.sgst),
    igst: rupees(sums.igst),
    gst: rupees(sums.cgst + sums.sgst + sums.igst),
    total: rupees(sums.total),
  };
}

async function finishInvoice(kind, input, state, errors, context, extra) {
  const { doc, meta } = input;
  const warnings = extra.warnings || [];
  if (!doc) warnings.push({ code: "PDF_MISSING", message: "No invoice PDF was supplied. Invoice date and PDF reconciliation are unavailable." });
  if (doc && state.ref && doc.number !== state.ref) {
    errors.add("invoice_number_mismatch", `PDF invoice ${doc.number} does not match CSV invoice ${state.ref}.`);
  }
  const rounding = extra.rounding || [];
  const reconciliation = reconcileInvoice(doc, extra.sums, extra.rows.length, { allowRounding: kind !== "domestic_invoice", errors, rounding });
  const { summary } = await matchAwbs(extra.rows, context);
  if (!summary.lookupAvailable) warnings.push({ code: "AWB_LOOKUP_UNAVAILABLE", message: "Shipment lookup was unavailable, so AWBs are shown as unmatched." });
  const existing = await knownDocuments(context, "invoice", state.ref);
  if (existing.exists) errors.add("duplicate_invoice", `Invoice ${state.ref} has already been imported.`);
  const crossDuplicates = typeof context.findExistingCharges === "function"
    ? await context.findExistingCharges(kind, state.ref, extra.charges)
    : [];
  for (const item of crossDuplicates) {
    extra.duplicates.push({ ...item, scope: "existing" });
    errors.add("duplicate_charge", `Charge ${item.identity} already exists on another invoice.`);
  }
  const categoryRows = extra.charges.map((charge) => ({ category: charge.category, amount: charge.amount }));
  return finish(kind, meta, errors, {
    warnings,
    roundingDiscrepancies: rounding,
    document: {
      reference: state.ref || null,
      date: doc?.date || null,
      type: kind,
      pdf: publicPdf(doc),
    },
    rowCount: input.table.rows.length,
    totals: {
      csv: { ...publicSums(extra.sums), ...extra.breakdown },
      pdf: doc ? publicSums({ ...doc, taxable: doc.subTotal }) : null,
    },
    reconciliation,
    awbMatch: summary,
    duplicates: {
      count: extra.duplicates.length + (existing.exists ? 1 : 0),
      documentAlreadyImported: existing.exists === true,
      storageChecked: existing.checked === true,
      items: extra.duplicates,
    },
    charges: extra.charges,
    rows: extra.rows,
    report: buildFinanceCategoryReport({
      charges: categoryRows,
      gst: rupees(doc ? doc.gst : extra.sums.cgst + extra.sums.sgst + extra.sums.igst),
      rounding: doc && reconciliation.status === "reconciled_with_rounding" ? reconciliation.totalDifference : "0.00",
    }),
    expenseSource: "official_invoice",
    walletUsedAsExpense: false,
    ...(extra.more || {}),
  });
}

export async function previewOfficialDomesticInvoice(files = {}, context = {}) {
  const input = await readInvoiceFiles("domestic_invoice", files);
  const { headers, rows: records } = input.table;
  requireCsvHeaders(headers, DOMESTIC_REQUIRED_HEADERS, "Domestic invoice CSV");
  const chargeColumns = headers.filter((name) => /^charge_/i.test(name));
  const badColumn = chargeColumns.find((name) => !/^charge_[A-Za-z0-9_]{1,30}$/.test(name));
  if (badColumn) throw financeFileError("CSV_HEADER", "Domestic invoice CSV has an unsupported charge column name.");

  const errors = errorCollector();
  const state = { ref: "" };
  const sums = emptySums();
  const breakdown = { freight: 0, rto: 0, reverse: 0, other: 0 };
  const surcharges = {};
  const seen = new Set();
  const duplicates = [];
  const charges = [];
  const rows = [];

  for (const { line, values } of records) {
    const before = errors.count;
    const awb = readAwb(values, "waybill_num", errors, line);
    const ref = readInvoiceRef(values, errors, line, state);
    const providerOrderId = readOrderRef(values, "order_id", errors, line);
    const status = readText(values, "status", errors, line);
    const packageType = readText(values, "package_type", errors, line);
    const pickupDate = readText(values, "pickup_date", errors, line);
    if (pickupDate && !isProviderTimestamp(pickupDate)) errors.add("date_invalid", "pickup_date is invalid.", line);
    const amounts = chargeColumns.map((column) => [column, readMoney(values, column, errors, line)]);
    const money = {
      taxable: readMoney(values, "gross_amount", errors, line),
      igst: readMoney(values, "IGST", errors, line),
      cgst: readMoney(values, "CGST", errors, line),
      sgst: readMoney(values, "SGST/UGST", errors, line),
      total: readMoney(values, "total_amount", errors, line),
    };
    if (errors.count > before) continue;

    const rowCharges = amounts.filter(([, paise]) => paise > 0).map(([column, paise]) => {
      const spec = FREIGHT_COLUMNS[column] || {
        chargeType: `other:${column.slice(7).toLowerCase()}`,
        category: "other",
        bucket: SURCHARGE_BUCKETS[column.toLowerCase()] || "other",
      };
      return { column, paise, ...spec, identity: invoiceChargeLineIdentity({ invoiceReference: ref, chargeType: spec.chargeType, awbNumber: awb }) };
    });
    const rowKey = `${ref}|${awb}`;
    if (seen.has(rowKey)) {
      duplicates.push({ row: line, identity: rowKey, scope: "file" });
      errors.add("duplicate_invoice_line", `AWB ${awb} appears more than once.`, line);
      continue;
    }
    seen.add(rowKey);

    // Each provider column is counted once. charge_RTO never absorbs charge_DL.
    const buckets = {};
    for (const charge of rowCharges) buckets[charge.bucket] = (buckets[charge.bucket] || 0) + charge.paise;
    const gst = money.cgst + money.sgst + money.igst;
    const expense = courierExpense({
      ...Object.fromEntries(Object.entries(buckets).map(([key, paise]) => [key, rupees(paise)])),
      gst: rupees(gst),
      rtoIncludesForward: false,
    });
    const chargeSum = rowCharges.reduce((sum, charge) => sum + charge.paise, 0);
    if (chargeSum !== money.taxable) errors.add("charges_mismatch", `Charges ${rupees(chargeSum)} do not equal gross_amount ${rupees(money.taxable)}.`, line);
    else if (expense.total !== rupees(money.total)) errors.add("row_total_mismatch", "gross_amount plus GST does not equal total_amount.", line);
    checkSharedGst({ ref, chargeType: "forward", awb, ...money }, errors, line);
    checkRowRates(input.doc, money, errors, line);

    addSums(sums, money);
    const rowSplit = { freight: 0, rto: 0, reverse: 0, other: 0 };
    for (const charge of rowCharges) {
      breakdown[charge.category] += charge.paise;
      rowSplit[charge.category] += charge.paise;
      if (charge.category === "other") surcharges[charge.column] = (surcharges[charge.column] || 0) + charge.paise;
      charges.push({
        identity: charge.identity,
        row: line,
        awb,
        providerOrderId,
        sourceColumn: charge.column,
        chargeType: charge.chargeType,
        category: charge.category,
        providerLineId: "",
        amount: rupees(charge.paise),
      });
    }
    rows.push({
      row: line,
      awb,
      providerOrderId,
      status,
      packageType,
      pickupDate: pickupDate || null,
      freight: rupees(rowSplit.freight),
      rto: rupees(rowSplit.rto),
      reverse: rupees(rowSplit.reverse),
      other: rupees(rowSplit.other),
      ...publicSums(money),
    });
  }

  return finishInvoice("domestic_invoice", input, state, errors, context, {
    sums, rows, charges, duplicates,
    breakdown: {
      freight: rupees(breakdown.freight),
      rto: rupees(breakdown.rto),
      reverse: rupees(breakdown.reverse),
      other: rupees(breakdown.other),
      surcharges: Object.fromEntries(Object.entries(surcharges).map(([key, paise]) => [key, rupees(paise)])),
    },
    more: { rtoIncludesForward: false },
  });
}

export async function previewOfficialVasInvoice(kind, files = {}, context = {}) {
  if (kind !== "communication_vas" && kind !== "protect_vas") throw financeFileError("KIND_INVALID", "Unknown VAS type.");
  const input = await readInvoiceFiles(kind, files);
  const { headers, rows: records } = input.table;
  requireCsvHeaders(headers, VAS_REQUIRED_HEADERS, "VAS invoice CSV");
  const isProtect = kind === "protect_vas";
  const errors = errorCollector();
  const state = { ref: "" };
  const sums = emptySums();
  const seen = new Set();
  const duplicates = [];
  const charges = [];
  const rows = [];
  const rounding = [];
  let chargeVasTotal = 0;

  for (const { line, values } of records) {
    const before = errors.count;
    const messageId = readText(values, "message_id", errors, line);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(messageId)) errors.add("message_id_invalid", "message_id is missing or invalid.", line);
    const identifierType = readText(values, "identifier_type", errors, line);
    if (headers.includes("identifier_type") && identifierType.toUpperCase() !== "WBN") {
      errors.add("identifier_type_unsupported", "Only WBN identifiers are supported.", line);
    }
    const awb = readAwb(values, "waybill_order_id", errors, line);
    const ref = readInvoiceRef(values, errors, line, state);
    const channel = readText(values, "channel", errors, line).toLowerCase();
    if (isProtect ? channel !== "protect" : !COMMUNICATION_CHANNELS.has(channel)) {
      errors.add("vas_channel_mismatch", `channel does not belong to ${isProtect ? "Protect" : "communication"} VAS.`, line);
    }
    const txnDate = readText(values, "txn_date", errors, line);
    if (!isProviderTimestamp(txnDate)) errors.add("date_invalid", "txn_date is invalid.", line);
    const statusType = readText(values, "status_type", errors, line).slice(0, 40);
    const chargeVas = readMoney(values, "charge_vas", errors, line);
    const money = {
      taxable: readMoney(values, "gross_amt", errors, line),
      cgst: readMoney(values, "cgst", errors, line),
      sgst: readMoney(values, "sgst", errors, line),
      igst: headers.includes("igst") ? readMoney(values, "igst", errors, line) : 0,
      total: readMoney(values, "total_amt", errors, line),
    };
    if (errors.count > before) continue;

    // Identity is the provider message, so several messages on one AWB all count.
    const key = messageId.toLowerCase();
    if (seen.has(key)) {
      duplicates.push({ row: line, identity: messageId, scope: "file" });
      errors.add("duplicate_message_id", `message_id ${messageId} appears more than once.`, line);
      continue;
    }
    seen.add(key);

    // Observed provider meaning: communication charge_vas excludes GST, Protect includes it.
    if (chargeVas !== (isProtect ? money.total : money.taxable)) {
      errors.add("charge_vas_mismatch", `charge_vas does not equal ${isProtect ? "total_amt" : "gross_amt"}.`, line);
    }
    checkSharedGst({ ref, chargeType: kind, awb, ...money }, errors, line);
    checkRowRates(input.doc, money, errors, line);
    const computed = money.taxable + money.cgst + money.sgst + money.igst;
    const diff = money.total - computed;
    if (Math.abs(diff) > VAS_ROW_ROUNDING_PAISE) {
      errors.add("row_total_mismatch", "gross_amt plus GST does not equal total_amt.", line);
    } else if (diff !== 0) {
      rounding.push(discrepancy("row", "total", money.total, computed, "sourceTotal", "computedTotal", { row: line, messageId }));
    }

    addSums(sums, money);
    chargeVasTotal += chargeVas;
    charges.push({
      identity: `${invoiceChargeLineIdentity({ invoiceReference: ref, chargeType: kind, awbNumber: awb })}|${messageId}`,
      row: line,
      awb,
      providerOrderId: "",
      sourceColumn: "gross_amt",
      chargeType: kind,
      category: kind,
      providerLineId: messageId,
      channel,
      txnDate,
      amount: rupees(money.taxable),
    });
    rows.push({
      row: line,
      awb,
      messageId,
      channel,
      statusType,
      txnDate,
      chargeVas: rupees(chargeVas),
      ...publicSums(money),
      rowRounding: rupees(diff),
    });
  }

  const perAwb = new Map();
  for (const row of rows) perAwb.set(row.awb, (perAwb.get(row.awb) || 0) + 1);
  return finishInvoice(kind, input, state, errors, context, {
    sums, rows, charges, duplicates, rounding,
    breakdown: { chargeVas: rupees(chargeVasTotal), chargeVasBasis: isProtect ? "including_gst" : "excluding_gst" },
    more: { awbsWithMultipleCharges: [...perAwb].filter(([, count]) => count > 1).map(([awb, count]) => ({ awb, count })) },
  });
}

/* ---------------- credit notes ---------------- */

function classifyCreditNote(doc) {
  const text = doc.lines.map((line) => `${line.item} ${line.description}`).join(" ");
  if (/short\s*(&|and)\s*excess|\bS&E\b/i.test(text)) return "short_excess_adjustment";
  if (/lost shipment/i.test(text) && /commercial/i.test(doc.title)) return "lost_shipment_commercial_credit";
  return "unclassified_credit";
}

function referencedDocument(doc) {
  const text = doc.lines.map((line) => line.description).join(" ");
  const match = /\b((?:DN|CN|EPL|EPVASP?L|INV)[A-Z]*\d{4,})\b/.exec(text);
  return match && match[1] !== doc.number ? match[1] : null;
}

function containsToken(haystack, token) {
  if (!haystack || !token) return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, "i").test(haystack);
}

function walletNotes(row) {
  const desc = row.description && typeof row.description === "object" ? row.description : {};
  const nested = desc.description && typeof desc.description === "object" ? desc.description : {};
  return clean(desc.notes || nested.remarks || "").slice(0, 300);
}

/**
 * A wallet credit of the same amount is only a possible overlap.
 * A final match needs the memo number carried by the wallet transaction itself,
 * or a server-held verified link. Callers must not pass client input as links.
 */
export function matchCreditNoteToWallet(note, walletRows = [], { verifiedLinks = [], walletChecked = true } = {}) {
  const amount = moneyPaise(note.amount);
  const candidates = [];
  for (const row of walletRows) {
    if (clean(row.transactionType) !== "credit") continue;
    const paise = strictPaise(String(row.amount ?? "").replace(/^-/, ""));
    if (paise !== amount) continue;
    const notes = walletNotes(row);
    const reference = clean(row.walletReference);
    const carriesIdentity = [row.serviceReference, row.providerReference, notes].some((value) => containsToken(clean(value), note.memoNumber));
    const link = verifiedLinks.find((item) => item.verified === true && item.memoNumber === note.memoNumber && item.walletReference === reference);
    const basis = [];
    basis.push("same_amount");
    if (/claim/i.test(notes) && note.classification === "lost_shipment_commercial_credit") basis.push("claim_note");
    if (carriesIdentity) basis.push("memo_number_in_wallet_transaction");
    if (link) basis.push("verified_link");
    candidates.push({
      walletReference: reference,
      amount: rupees(paise),
      transactionDate: row.transactionDate ? String(row.transactionDate instanceof Date ? row.transactionDate.toISOString() : row.transactionDate).slice(0, 10) : null,
      awb: clean(row.awbNumber) || null,
      notes: notes || null,
      basis,
      identityVerified: carriesIdentity || Boolean(link),
    });
  }
  const verified = candidates.filter((item) => item.identityVerified);
  let status = walletChecked ? "no_wallet_overlap" : "wallet_not_checked";
  if (verified.length === 1) status = "verified_match";
  else if (candidates.length) status = "possible_match";
  return {
    status,
    finalMatch: status === "verified_match" ? verified[0].walletReference : null,
    requiresVerifiedIdentity: status === "possible_match",
    candidates: candidates.map((item) => ({ ...item, identityVerified: status === "verified_match" && item.identityVerified })),
    walletCreditCountedSeparately: false,
    recognizedCredit: note.amount,
  };
}

async function readWalletForOverlap(file) {
  const meta = validateWalletReportUploadMeta({ originalname: file.originalname, mimetype: file.mimetype, size: file.buffer?.length || 0 });
  if (!meta.ok) throw financeFileError(meta.errors[0].code, meta.errors[0].message);
  let parsed;
  try {
    parsed = await parseDelhiveryWalletReportXlsx(file.buffer);
  } catch {
    throw financeFileError("WALLET_REPORT_PARSE_FAILED", "Unable to parse WalletReport workbook.");
  }
  const structure = validateWalletReportStructure(parsed.sheetsPresent);
  if (!structure.ok) throw financeFileError(structure.errors[0].code, structure.errors[0].message);
  if (!parsed.ok) throw financeFileError("WALLET_REPORT_INVALID", "WalletReport has rows that could not be parsed.");
  return parsed;
}

export async function previewOfficialCreditNote(files = {}, context = {}) {
  const pdf = requireFinanceFile(files.pdf, [".pdf"], "Credit note PDF");
  const doc = await parseOfficialFinancePdf(pdf.buffer);
  if (doc.documentType !== "credit_note") throw financeFileError("PDF_WRONG_DOCUMENT", "The PDF is an invoice, not a credit note.");
  const errors = errorCollector();
  const warnings = [];
  checkPdfArithmetic(doc, errors);
  if (doc.total <= 0) errors.add("amount_invalid", "Credit note amount must be greater than zero.");

  const classification = classifyCreditNote(doc);
  if (classification === "unclassified_credit") warnings.push({ code: "CREDIT_UNCLASSIFIED", message: "This credit note type is not recognized and needs manual review." });
  const reference = referencedDocument(doc);
  if (!reference) warnings.push({ code: "NO_REFERENCED_DOCUMENT", message: "The credit note does not state a referenced document number." });

  const note = {
    memoNumber: doc.number,
    date: doc.date,
    noteType: "credit",
    documentTitle: doc.title,
    classification,
    amount: rupees(doc.total),
    amountBasis: doc.totalStated ? "total" : "sub_total",
    reason: doc.lines.map((line) => line.description || line.item).join("; "),
    referencedDocument: reference,
    sourceReference: doc.sourceReference,
    awb: /^\d{11,14}$/.test(doc.sourceReference || "") ? doc.sourceReference : null,
  };

  const existing = await knownDocuments(context, "credit_note", note.memoNumber);
  if (existing.exists) errors.add("duplicate_credit_note", `Credit note ${note.memoNumber} has already been imported.`);

  let walletRows = [];
  let walletChecked = false;
  let walletSummary = null;
  if (files.wallet) {
    const parsed = await readWalletForOverlap(files.wallet);
    walletRows = parsed.transactions;
    walletChecked = true;
    walletSummary = parsed.reconciliation;
  }
  if (typeof context.loadWalletCredits === "function") {
    const stored = await context.loadWalletCredits();
    const known = new Set(walletRows.map((row) => row.walletReference));
    walletRows = [...walletRows, ...stored.filter((row) => !known.has(row.walletReference))];
    if (stored.length) walletChecked = true;
  }
  const verifiedLinks = typeof context.loadVerifiedLinks === "function" ? await context.loadVerifiedLinks(note.memoNumber) : [];
  const walletOverlap = matchCreditNoteToWallet(note, walletRows, { verifiedLinks, walletChecked });
  if (!walletChecked) warnings.push({ code: "WALLET_NOT_CHECKED", message: "Attach a WalletReport to check for an overlapping wallet credit." });

  const awbRows = [...new Set([note.awb, ...walletOverlap.candidates.map((item) => item.awb)].filter(Boolean))].map((awb) => ({ awb }));
  const { summary } = await matchAwbs(awbRows, context);

  return finish("credit_debit_note", {
    pdf: pdf.name,
    pdfSha256: sha256(pdf.buffer),
    wallet: files.wallet ? safeFilename(files.wallet.originalname) : null,
    walletSha256: files.wallet ? sha256(requireFinanceFile(files.wallet, [".xlsx"], "WalletReport").buffer) : null,
  }, errors, {
    warnings,
    document: { reference: note.memoNumber, date: note.date, type: classification, pdf: publicPdf(doc) },
    note,
    rowCount: doc.lines.length,
    totals: { csv: null, pdf: publicSums({ ...doc, taxable: doc.subTotal }) },
    walletOverlap,
    awbMatch: summary,
    rows: awbRows,
    duplicates: { count: existing.exists ? 1 : 0, documentAlreadyImported: existing.exists === true, storageChecked: existing.checked === true, items: [] },
    report: buildFinanceCategoryReport({ credits: [note], wallet: walletSummary }),
  });
}

/* ---------------- COD remittance ---------------- */

const COD_META_FIELDS = ["remittanceId", "remittanceDate", "transactionId", "amount", "providerStatus"];

function readCodMetadata(input, errors) {
  const meta = Object.fromEntries(COD_META_FIELDS.map((key) => [key, clean(typeof input?.[key] === "string" ? input[key] : "") || null]));
  if (meta.remittanceId && !REFERENCE.test(meta.remittanceId)) {
    errors.add("remittance_id_invalid", "Remittance ID is invalid.");
    meta.remittanceId = null;
  }
  if (meta.remittanceDate && !isIsoDate(meta.remittanceDate)) {
    errors.add("remittance_date_invalid", "Remittance date must be YYYY-MM-DD.");
    meta.remittanceDate = null;
  }
  if (meta.transactionId && !/^[A-Za-z0-9-]{6,40}$/.test(meta.transactionId)) {
    errors.add("transaction_id_invalid", "Transaction ID is invalid.");
    meta.transactionId = null;
  }
  if (meta.amount) {
    const paise = strictPaise(meta.amount);
    if (paise == null) errors.add("remittance_amount_invalid", "Remittance amount must be an exact amount.");
    meta.amount = paise == null ? null : rupees(paise);
  }
  if (meta.providerStatus && !/^[A-Za-z _-]{2,40}$/.test(meta.providerStatus)) {
    errors.add("provider_status_invalid", "Provider status is invalid.");
    meta.providerStatus = null;
  }
  return meta;
}

export async function previewOfficialCodRemittance(files = {}, metadata = {}, context = {}) {
  const upload = requireFinanceFile(files.file, [".zip", ".csv"], "COD remittance file");
  const extracted = upload.extension === ".zip" ? extractSingleCsvFromZip(upload.buffer) : { name: upload.name, buffer: upload.buffer };
  const { headers, rows: records } = parseFinanceCsv(decodeCsvBuffer(extracted.buffer));
  requireCsvHeaders(headers, COD_REQUIRED_HEADERS, "COD remittance CSV");

  const errors = errorCollector();
  const warnings = [];
  const meta = readCodMetadata(metadata, errors);
  const missingMetadata = COD_META_FIELDS.filter((key) => !meta[key]);
  if (missingMetadata.length) {
    warnings.push({ code: "METADATA_MISSING", message: `Remittance metadata not supplied: ${missingMetadata.join(", ")}. The CSV does not carry these fields.` });
  }
  // The filename is only a cross-check. It never fills in missing metadata.
  const fileRef = /^(R\d{10,})\.(zip|csv)$/i.exec(upload.name)?.[1];
  if (fileRef && meta.remittanceId && fileRef.toUpperCase() !== meta.remittanceId.toUpperCase()) {
    errors.add("remittance_id_mismatch", "Remittance ID does not match the uploaded filename.");
  }

  const rows = [];
  const duplicates = [];
  const seen = new Set();
  let payableTotal = 0;
  let codTotal = 0;
  for (const { line, values } of records) {
    const before = errors.count;
    const awb = readAwb(values, "Waybill Number", errors, line);
    const providerOrderId = readOrderRef(values, "Order Number", errors, line);
    const paymentMode = readText(values, "Payment Mode", errors, line);
    const status = readText(values, "Status", errors, line);
    const pincode = readText(values, "Pincode", errors, line);
    const payable = readMoney(values, "Amount Payable", errors, line);
    const cod = readMoney(values, "COD Amount", errors, line);
    if (paymentMode.toUpperCase() !== "COD") errors.add("payment_mode_unsupported", "Payment Mode must be COD.", line);
    if (pincode && !/^\d{6}$/.test(pincode)) errors.add("pincode_invalid", "Pincode is invalid.", line);
    if (errors.count > before) continue;
    if (seen.has(awb)) {
      duplicates.push({ row: line, identity: awb, scope: "file" });
      errors.add("duplicate_settlement", `AWB ${awb} appears more than once.`, line);
      continue;
    }
    seen.add(awb);
    if (payable > cod) {
      errors.add("payable_exceeds_cod", "Amount Payable exceeds COD Amount.", line);
      continue;
    }
    payableTotal += payable;
    codTotal += cod;
    rows.push({
      row: line,
      awb,
      providerOrderId,
      paymentMode,
      shipmentStatus: status,
      pincode: pincode || null,
      amountPayable: rupees(payable),
      codAmount: rupees(cod),
      deduction: rupees(cod - payable),
      remittanceId: meta.remittanceId,
      remittanceDate: meta.remittanceDate,
      transactionId: meta.transactionId,
      providerStatus: meta.providerStatus,
    });
  }
  if (meta.amount && moneyPaise(meta.amount) !== payableTotal) {
    errors.add("remittance_amount_mismatch", `Remittance amount ${meta.amount} does not match CSV total ${rupees(payableTotal)}.`);
  }

  const { summary, shipments } = await matchAwbs(rows, context);
  if (!summary.lookupAvailable) warnings.push({ code: "AWB_LOOKUP_UNAVAILABLE", message: "Shipment lookup was unavailable, so AWBs are shown as unmatched." });
  const existing = await knownDocuments(context, "settlement", meta.remittanceId);
  if (existing.exists) errors.add("duplicate_remittance", `Remittance ${meta.remittanceId} has already been imported.`);
  const crossDuplicates = typeof context.findExistingSettlements === "function"
    ? await context.findExistingSettlements(meta, rows.map((row) => row.awb))
    : [];
  for (const item of crossDuplicates) {
    duplicates.push({ ...item, scope: "existing" });
    errors.add("duplicate_settlement", `${item.identity} already exists in another remittance.`);
  }

  const settlementRows = rows.map((row) => ({
    awb: row.awb,
    settlementReference: row.remittanceId || "",
    settlementDate: row.remittanceDate || "",
    utr: row.transactionId || "",
    remittance: row.amountPayable,
    collected: row.codAmount,
    deduction: row.deduction,
    bankVerified: false,
  }));
  const ordersByAwb = Object.fromEntries(Object.entries(shipments).map(([awb, s]) => [awb, {
    id: s.orderId, order_number: s.orderNumber, cod_due: s.codDue ?? "0", payment_method: s.paymentMethod, order_status: s.orderStatus,
  }]));
  const shared = previewCodSettlementImport(settlementRows, { knownAwbs: summary.matched, ordersByAwb });
  const remitted = /^completed$/i.test(meta.providerStatus || "");
  rows.forEach((row, index) => {
    const entry = shared.results[index].entry;
    row.expectedCodDue = entry.expectedCodDue;
    row.entryStatus = entry.entryStatus;
    row.discrepancyCode = entry.discrepancyCode;
    row.bankVerified = false;
    row.settlementStatus = "pending_reconciliation";
  });

  const mismatched = rows.filter((row) => ["partial_settlement", "amount_mismatch"].includes(row.discrepancyCode)).length;
  if (mismatched) {
    warnings.push({ code: "COD_AMOUNT_DISCREPANCY", message: `${mismatched} row${mismatched === 1 ? " differs" : "s differ"} from the COD due on the shipment.` });
  }

  const receivable = codReceivable({
    paymentMode: "cod",
    codDue: rupees(codTotal),
    collected: rupees(codTotal),
    providerRemittance: rupees(payableTotal),
    bankReceipt: "0.00",
    bankVerified: false,
  });

  return finish("cod_remittance", {
    upload: upload.name,
    csv: extracted.name,
    csvSha256: sha256(extracted.buffer),
    fileSha256: sha256(upload.buffer),
  }, errors, {
    warnings,
    document: { reference: meta.remittanceId, date: meta.remittanceDate, type: "cod_remittance", pdf: null },
    metadata: { ...meta, source: missingMetadata.length < COD_META_FIELDS.length ? "operator_supplied" : null, missing: missingMetadata },
    rowCount: records.length,
    totals: {
      csv: { amountPayable: rupees(payableTotal), codAmount: rupees(codTotal), deduction: rupees(codTotal - payableTotal) },
      pdf: null,
    },
    settlement: {
      providerRemittanceStatus: remitted ? "remitted" : (meta.providerStatus ? "provider_status_unconfirmed" : "unknown"),
      bankVerification: "unverified",
      verifiedBankReceipt: receivable.verifiedBankReceipt,
      settlementStatus: "pending_reconciliation",
      receivableStatus: receivable.status,
      settled: false,
    },
    awbMatch: summary,
    duplicates: {
      count: duplicates.length + (existing.exists ? 1 : 0),
      documentAlreadyImported: existing.exists === true,
      storageChecked: existing.checked === true,
      items: duplicates,
    },
    rows,
    report: buildFinanceCategoryReport({ cod: { remitted: rupees(payableTotal), verified: "0.00" } }),
  });
}

/* ---------------- bank credit reconciliation ---------------- */

/**
 * Strict wrapper over the existing matcher. Operator-entered evidence can show a
 * candidate match; only server-held verified credits count as verified settlement.
 */
export function previewOfficialBankReconciliation(input = {}, { verifiedCredits = [] } = {}) {
  const errors = errorCollector();
  const remittance = input?.remittance && typeof input.remittance === "object" ? input.remittance : {};
  const credits = Array.isArray(input?.bankCredits) ? input.bankCredits : [];
  if (credits.length > 50) throw financeFileError("TOO_MANY_ROWS", "At most 50 bank credits can be checked at once.");
  const text = (value) => (typeof value === "string" ? clean(value) : "");
  const ref = (value) => text(value).toUpperCase();

  const remittanceId = text(remittance.remittanceId);
  const transactionId = ref(remittance.transactionId);
  const remittanceDate = text(remittance.remittanceDate);
  const amount = strictPaise(text(remittance.amount));
  if (!REFERENCE.test(remittanceId)) errors.add("remittance_id_invalid", "Remittance ID is required.");
  if (!/^[A-Z0-9-]{6,40}$/.test(transactionId)) errors.add("transaction_id_invalid", "Remittance transaction ID is required.");
  if (amount == null || amount === 0) errors.add("remittance_amount_invalid", "Remittance amount must be a positive exact amount.");
  if (remittanceDate && !isIsoDate(remittanceDate)) errors.add("remittance_date_invalid", "Remittance date must be YYYY-MM-DD.");

  const seen = new Set();
  const duplicates = [];
  const accepted = [];
  credits.forEach((credit, index) => {
    const line = index + 1;
    const before = errors.count;
    const reference = ref(credit?.bankReference);
    const paise = strictPaise(text(credit?.amount));
    const date = text(credit?.creditDate);
    if (!/^[A-Z0-9-]{6,40}$/.test(reference)) errors.add("bank_reference_invalid", "Bank reference is required.", line);
    if (paise == null || paise === 0) errors.add("bank_amount_invalid", "Bank credit amount must be a positive exact amount.", line);
    if (!isIsoDate(date)) errors.add("bank_date_invalid", "Bank credit date must be YYYY-MM-DD.", line);
    if (errors.count > before) return;
    if (seen.has(reference)) {
      duplicates.push({ row: line, identity: reference, scope: "request" });
      errors.add("duplicate_bank_credit", `Bank reference ${reference} appears more than once.`, line);
      return;
    }
    seen.add(reference);
    if (reference === transactionId && isIsoDate(remittanceDate) && date < remittanceDate) {
      errors.add("bank_date_before_remittance", "Bank credit date is before the remittance date.", line);
      return;
    }
    const serverVerified = verifiedCredits.some((item) => item.verified === true && ref(item.bankReference) === reference && strictPaise(item.amount) === paise);
    accepted.push({ row: line, bankReference: reference, amount: rupees(paise), creditDate: date, bankVerified: serverVerified });
  });

  const base = { remittanceId: remittanceId || null, transactionId: transactionId || null, amount: amount == null ? null : rupees(amount) };
  let result = { matchStatus: "invalid", evidenceStatus: "invalid", settlementStatus: "pending_reconciliation", verifiedBankReceipt: "0.00", difference: null, errors: [] };
  let unmatchedBankCredits = [];
  if (!errors.count) {
    const shared = previewBankCreditMatch({ settlements: [{ utr: transactionId, remittance: rupees(amount) }], bankCredits: accepted });
    const match = shared.results[0];
    const credit = accepted.find((item) => item.bankReference === transactionId);
    const verified = match.matchStatus === "matched";
    result = {
      matchStatus: match.matchStatus,
      evidenceStatus: verified ? "verified_bank_settlement" : match.matchStatus === "bank_verification_pending" ? "candidate_match_unverified" : match.matchStatus,
      settlementStatus: verified ? "bank_verified" : "pending_reconciliation",
      verifiedBankReceipt: verified ? match.remittance : "0.00",
      difference: credit ? rupees(moneyPaise(credit.amount) - amount) : null,
      errors: match.errors,
    };
    unmatchedBankCredits = shared.unmatchedBankCredits.map(({ bankReference, amount: value }) => ({ bankReference, amount: value }));
  }
  return finish("bank_reconciliation", {}, errors, {
    document: { reference: base.remittanceId, date: remittanceDate || null, type: "bank_reconciliation", pdf: null },
    rowCount: credits.length,
    remittance: base,
    result: { ...result, settled: false },
    unmatchedBankCredits,
    rows: accepted,
    duplicates: { count: duplicates.length, documentAlreadyImported: false, storageChecked: false, items: duplicates },
    report: buildFinanceCategoryReport({ cod: { remitted: base.amount || "0.00", verified: result.verifiedBankReceipt } }),
  });
}

export function fingerprintOfficialPreview(kind, files = {}, metadata = {}) {
  return crypto.createHash("sha256").update(JSON.stringify({
    kind: clean(kind),
    csvSha256: files.csvSha256 || null,
    pdfSha256: files.pdfSha256 || null,
    walletSha256: files.walletSha256 || files.fileSha256 || null,
    remittanceId: clean(metadata.remittanceId || "") || null,
    remittanceDate: clean(metadata.remittanceDate || "") || null,
    transactionId: clean(metadata.transactionId || "") || null,
    amount: clean(metadata.amount || "") || null,
    providerStatus: clean(metadata.providerStatus || "") || null,
  })).digest("hex");
}

export async function previewOfficialFinanceDocument(kind, files = {}, metadata = {}, context = {}) {
  try {
    let preview;
    switch (kind) {
      case "domestic_invoice": preview = await previewOfficialDomesticInvoice(files, context); break;
      case "communication_vas":
      case "protect_vas": preview = await previewOfficialVasInvoice(kind, files, context); break;
      case "credit_debit_note": preview = await previewOfficialCreditNote(files, context); break;
      case "cod_remittance": preview = await previewOfficialCodRemittance(files, metadata, context); break;
      default: throw financeFileError("KIND_INVALID", "Unknown finance preview type.");
    }
    return { ...preview, previewFingerprint: fingerprintOfficialPreview(kind, preview.files || {}, metadata) };
  } catch (error) {
    if (!error?.financeFile) throw error;
    return {
      ok: false,
      valid: false,
      kind,
      code: error.code,
      message: error.message,
      validationErrors: [{ code: error.code, message: error.message }],
      ...safetyFlags(),
    };
  }
}
