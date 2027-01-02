/**
 * STEP 29-F78 / STEP 38-G2 — Delhivery wallet transaction reconciliation.
 * Import/list/match only. No invented provider wallet API.
 * Official WalletReport XLSX parser feeds existing preview/persist (gates stay OFF).
 */

import ExcelJS from "exceljs";
import {
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  DELHIVERY_PROTECTED_LIVE_AWB,
  WALLET_TRANSACTION_TYPES,
  assertFinanceImportPersistAllowed,
  assertNotProtectedLiveBackfill,
  assertSupportedCurrency,
  clean,
  moneyText,
  resolveFinanceProviderFormatVerified,
  toCsv,
  withFinanceImportTransaction,
  describeFinanceImportGates,
} from "./delhivery-finance-guards.js";

/** Wallet charge classes from official WalletReport sheets (preview/review only). */
export const WALLET_CHARGE_CLASSES = Object.freeze([
  "manifested_shipment",
  "dto_deduction",
  "protect_vas",
  "ndr_whatsapp",
  "refund",
  "recharge",
  "deduction_other",
]);

const PRIMARY_TXN_SHEETS = Object.freeze([
  "Deductions",
  "Refunds",
  "Recharges",
]);

const DUPLICATE_TXN_SHEETS = Object.freeze([
  "AWB Deductions",
  "AWB Refunds",
]);

const ALL_TXN_SHEETS = Object.freeze([...PRIMARY_TXN_SHEETS, ...DUPLICATE_TXN_SHEETS]);

function roundMoney2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return (Math.round(n * 100) / 100).toFixed(2);
}

/** IEEE residue is far below a tenth of a paisa; genuine fractional paise stay rejected. */
const WALLET_REPORT_FLOAT_NOISE = 1e-8;
const WALLET_REPORT_MAX_ABS_RUPEES = 1e10;
const WALLET_REPORT_MAX_DIGIT_COUNT = 20;

function formatWalletReportMoney(n) {
  const rounded = Math.round(n * 100) / 100;
  const text = rounded.toFixed(2);
  return text === "-0.00" ? "0.00" : text;
}

function normalizeWalletReportNumber(n) {
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n) > WALLET_REPORT_MAX_ABS_RUPEES) return null;
  const rounded = Math.round(n * 100) / 100;
  const diff = Math.abs(n - rounded);
  if (diff === 0 || diff <= WALLET_REPORT_FLOAT_NOISE) {
    return formatWalletReportMoney(n);
  }
  return null;
}

/**
 * WalletReport-only money parse.
 * Accepts exact 2-decimal amounts and genuine provider IEEE/Excel float artifacts
 * such as 86.05000000000001. Rejects invalid text, unsafe magnitude/precision,
 * and genuine fractional-paise values. Does not change global moneyText.
 */
export function normalizeWalletReportMoney(value) {
  if (value == null || value === "") return null;
  if (typeof value === "object") {
    if (value.result != null) return normalizeWalletReportMoney(value.result);
    if (typeof value.value === "number") return normalizeWalletReportNumber(value.value);
    if (value.value != null && value.value !== "") return normalizeWalletReportMoney(value.value);
    if ("text" in value || "value" in value) {
      const text = cellAsProviderString(value);
      return text ? normalizeWalletReportMoney(text) : null;
    }
  }
  if (typeof value === "number") return normalizeWalletReportNumber(value);

  const text = clean(String(value)).replace(/,/g, "");
  if (!text) return null;
  const exact = moneyText(text, { allowNegative: true });
  if (exact != null) return exact;
  if (!/^-?\d+\.\d+$/.test(text)) return null;
  const digits = text.replace("-", "").replace(".", "");
  if (digits.length > WALLET_REPORT_MAX_DIGIT_COUNT) return null;
  return normalizeWalletReportNumber(Number(text));
}

/**
 * Prefer Excel displayed text so Txn ID / AWB / bank refs stay strings
 * (avoids float precision loss on large numeric cells).
 */
export function cellAsProviderString(cell) {
  if (cell == null) return "";
  if (typeof cell === "object" && !(cell instanceof Date) && "text" in cell) {
    const text = clean(cell.text);
    if (text) return text;
  }
  const value = typeof cell === "object" && cell && "value" in cell ? cell.value : cell;
  if (value == null || value === "") return "";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) && !Number.isInteger(value)) {
      return roundMoney2(value) || String(value);
    }
    if (!Number.isSafeInteger(value)) {
      // Large integer beyond safe precision — refuse silent corruption.
      return clean(String(value));
    }
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if (value.text != null) return clean(value.text);
    if (value.result != null) return cellAsProviderString(value.result);
    if (Array.isArray(value.richText)) return clean(value.richText.map((part) => part.text).join(""));
    return "";
  }
  return clean(value);
}

export function moneyFromWalletCell(value) {
  return normalizeWalletReportMoney(value);
}

/**
 * Safe Description JSON parse — never throws; never uses rs as wallet amount authority.
 */
export function parseWalletDescriptionJson(raw) {
  const text = clean(raw);
  if (!text) return { ok: true, empty: true, value: null, descriptionRs: null };
  if (!(text.startsWith("{") || text.startsWith("["))) {
    return { ok: false, empty: false, value: null, descriptionRs: null, error: "not_json" };
  }
  try {
    const value = JSON.parse(text);
    const descriptionRs = value && typeof value === "object" && value.rs != null
      ? moneyFromWalletCell(value.rs)
      : null;
    return { ok: true, empty: false, value, descriptionRs };
  } catch {
    return { ok: false, empty: false, value: null, descriptionRs: null, error: "invalid_json" };
  }
}

/**
 * Shipment AWB vs service / VAS reference.
 * Service refs (EPVAS…, *-ndr, VAS labels) must not be treated as shipment AWBs.
 */
export function isShipmentAwbCandidate(value) {
  const text = clean(value);
  if (!text) return false;
  if (/ndr$/i.test(text)) return false;
  if (/^EPVAS/i.test(text)) return false;
  if (/VAS/i.test(text)) return false;
  if (/^MRC\d+/i.test(text)) return false;
  if (/^MTX\d+/i.test(text)) return false;
  // Official Delhivery waybill numbers in this report are 14-digit numerics.
  if (/^\d{11,14}$/.test(text)) return true;
  return false;
}

/**
 * Timezone-aware vs timezone-unspecified timestamps.
 * Does not convert unspecified local wall times into UTC.
 */
export function parseWalletTimestamp(raw) {
  const text = clean(raw);
  if (!text) {
    return {
      raw: null,
      transactionDate: null,
      timezoneSemantics: "missing",
      hasExplicitOffset: false,
    };
  }
  const explicitOffset = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text)
    || /T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{4}$/.test(text);
  if (explicitOffset) {
    const normalized = text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const ms = Date.parse(normalized);
    if (Number.isFinite(ms)) {
      const iso = new Date(ms).toISOString();
      return {
        raw: text,
        transactionDate: iso.slice(0, 10),
        timezoneSemantics: "explicit_offset",
        hasExplicitOffset: true,
        instantUtc: iso,
      };
    }
    return {
      raw: text,
      transactionDate: null,
      timezoneSemantics: "explicit_unparsed",
      hasExplicitOffset: true,
    };
  }
  const naive = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/);
  if (naive) {
    return {
      raw: text,
      transactionDate: naive[1],
      timezoneSemantics: "unspecified",
      hasExplicitOffset: false,
      wallTime: `${naive[1]} ${naive[2]}`,
    };
  }
  const dateOnly = text.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) {
    return {
      raw: text,
      transactionDate: dateOnly[1],
      timezoneSemantics: "unspecified",
      hasExplicitOffset: false,
    };
  }
  return {
    raw: text,
    transactionDate: null,
    timezoneSemantics: "unparsed",
    hasExplicitOffset: false,
  };
}

export function classifyWalletCharge({
  sheetName = "",
  providerType = "",
  awbOrRef = "",
  shipmentStatus = "",
  description = null,
} = {}) {
  const sheet = clean(sheetName).toLowerCase();
  const type = clean(providerType).toLowerCase();
  const status = clean(shipmentStatus).toLowerCase();
  const desc = description && typeof description === "object" ? description : {};
  const nested = desc.description && typeof desc.description === "object" ? desc.description : {};
  const notes = clean(desc.notes || nested.remarks || nested.service_type || "");
  const st = clean(desc.st || status);

  if (sheet.includes("recharge") || type === "recharge") return "recharge";
  if (sheet.includes("refund") || type === "credit") return "refund";

  if (/protect/i.test(notes) || clean(nested.vas_type).toLowerCase() === "protect") {
    return "protect_vas";
  }
  if (
    /ndr/i.test(notes)
    || /whatsapp/i.test(notes)
    || /ndr$/i.test(clean(awbOrRef))
    || /^EPVAS/i.test(clean(awbOrRef))
    || /VAS Services:NDR/i.test(clean(nested.service_type))
  ) {
    return "ndr_whatsapp";
  }
  if (st.toLowerCase() === "dto" || status === "dto") return "dto_deduction";
  if (st.toLowerCase() === "manifested" || status === "manifested") return "manifested_shipment";
  if (type === "debit" || sheet.includes("deduction")) return "deduction_other";
  return "deduction_other";
}

function mapChargeClassToTransactionType(chargeClass) {
  if (chargeClass === "recharge") return "recharge";
  if (chargeClass === "refund") return "credit";
  return "deduction";
}

function headerIndexMap(headerCells = []) {
  const map = {};
  headerCells.forEach((raw, index) => {
    const key = clean(raw).toLowerCase();
    if (key) map[key] = index;
  });
  return map;
}

function pick(map, rowValues, names = []) {
  for (const name of names) {
    if (map[name] != null && rowValues[map[name]] != null && rowValues[map[name]] !== "") {
      return rowValues[map[name]];
    }
  }
  return "";
}

function sheetRowsAsValues(worksheet) {
  const rows = [];
  if (!worksheet) return rows;
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const values = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      values[col - 1] = cell;
    });
    rows.push(values);
  });
  return rows;
}

function parseSummarySheet(worksheet) {
  const summary = {
    openingBalance: null,
    totalRecharges: null,
    totalRefunds: null,
    totalDeductions: null,
  };
  for (const cells of sheetRowsAsValues(worksheet)) {
    const label = clean(cellAsProviderString(cells[0])).toLowerCase();
    const amount = moneyFromWalletCell(cells[1]?.value ?? cells[1]);
    if (!label || amount == null) continue;
    if (label.includes("opening")) summary.openingBalance = amount;
    else if (label.includes("recharge")) summary.totalRecharges = amount;
    else if (label.includes("refund")) summary.totalRefunds = amount;
    else if (label.includes("deduction")) summary.totalDeductions = amount;
  }
  return summary;
}

function normalizeTxnSheetRow({
  sheetName,
  headerMap,
  cells,
  sourceSheetRole,
}) {
  const dateRaw = cellAsProviderString(pick(headerMap, cells, ["date & time", "date", "datetime"]));
  const milesCell = pick(headerMap, cells, ["miles"]);
  const miles = moneyFromWalletCell(milesCell);
  const awbOrRef = cellAsProviderString(pick(headerMap, cells, ["awb"]));
  const txnId = cellAsProviderString(pick(headerMap, cells, ["txn id", "txnid", "transaction id"]));
  const bankTxnId = cellAsProviderString(pick(headerMap, cells, ["bank txn id", "bank txnid"]));
  const providerType = cellAsProviderString(pick(headerMap, cells, ["type"]));
  const descriptionRaw = cellAsProviderString(pick(headerMap, cells, ["description"]));
  const status = cellAsProviderString(pick(headerMap, cells, ["status"]));
  const shipmentStatus = cellAsProviderString(pick(headerMap, cells, ["shipment status"]));
  const walletId = cellAsProviderString(pick(headerMap, cells, ["wallet id"]));

  if (!txnId && miles == null && !clean(cellAsProviderString(milesCell))) return null;

  const descParsed = parseWalletDescriptionJson(descriptionRaw);
  const timestamp = parseWalletTimestamp(dateRaw);
  const chargeClass = classifyWalletCharge({
    sheetName,
    providerType: providerType || (clean(sheetName).toLowerCase().includes("recharge") ? "recharge" : ""),
    awbOrRef,
    shipmentStatus,
    description: descParsed.value,
  });
  const transactionType = mapChargeClassToTransactionType(chargeClass);
  const shipmentAwb = isShipmentAwbCandidate(awbOrRef) ? awbOrRef : "";
  const serviceReference = shipmentAwb ? "" : awbOrRef;

  // Amount authority is Miles only — never Description.rs (DTO rs can differ).
  let amount = miles;
  if (amount == null) {
    const milesPresent = Boolean(clean(cellAsProviderString(milesCell)));
    return { ok: false, problems: [milesPresent ? "miles_invalid" : "miles_required"], txnId };
  }
  if (transactionType === "deduction" && !String(amount).startsWith("-")) {
    amount = `-${amount}`;
  }

  const observedCod = descParsed.value && descParsed.value.cod != null
    ? moneyFromWalletCell(descParsed.value.cod)
    : null;

  return {
    ok: true,
    sheetName,
    sourceSheetRole,
    walletReference: txnId,
    transactionType,
    amount,
    miles: miles && String(miles).replace(/^-/, "") || miles,
    descriptionRs: descParsed.descriptionRs,
    usedDescriptionRsForAmount: false,
    awbNumber: shipmentAwb || null,
    serviceReference: serviceReference || null,
    providerReference: bankTxnId || serviceReference || walletId || null,
    chargeClass,
    matchStatus: shipmentAwb ? "awb_linked" : "unmatched",
    transactionDate: timestamp.transactionDate,
    timestamp,
    descriptionParseOk: descParsed.ok,
    description: descParsed.value,
    providerStatus: status || null,
    shipmentStatus: shipmentStatus || null,
    observedCod,
    isFinalCourierExpense: false,
    treatObservedWalletAsActual: false,
  };
}

/**
 * Parse official Delhivery WalletReport XLSX (Summary + txn sheets).
 * Dedupes repeated AWB sheets and repeated Txn IDs. Does not persist.
 */
export async function parseDelhiveryWalletReportXlsx(input, options = {}) {
  if (input && typeof input === "object" && Array.isArray(input.worksheets) && typeof input.getWorksheet === "function") {
    return parseDelhiveryWalletReportWorkbook(input, options);
  }
  const workbook = new ExcelJS.Workbook();
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    await workbook.xlsx.load(input);
  } else if (typeof input === "string") {
    await workbook.xlsx.readFile(input);
  } else {
    throw Object.assign(new Error("Wallet report input must be a file path or Buffer"), { code: "WALLET_REPORT_INPUT" });
  }
  return parseDelhiveryWalletReportWorkbook(workbook, options);
}

export function parseDelhiveryWalletReportWorkbook(workbook, options = {}) {
  const expectedClosing = options.expectedClosingBalance != null
    ? roundMoney2(options.expectedClosingBalance)
    : null;

  const sheetNames = (workbook.worksheets || []).map((ws) => ws.name);
  const byName = new Map((workbook.worksheets || []).map((ws) => [clean(ws.name).toLowerCase(), ws]));

  const summarySheet = byName.get("summary");
  const summary = summarySheet
    ? parseSummarySheet(summarySheet)
    : {
      openingBalance: null,
      totalRecharges: null,
      totalRefunds: null,
      totalDeductions: null,
    };

  const seenTxn = new Map();
  const discardedDuplicates = [];
  const parseProblems = [];
  const sheetStats = {};

  const processSheet = (sheetName, sourceSheetRole) => {
    const ws = byName.get(clean(sheetName).toLowerCase());
    sheetStats[sheetName] = { present: Boolean(ws), rows: 0, accepted: 0, duplicateTxnSkipped: 0 };
    if (!ws) return;
    const matrix = sheetRowsAsValues(ws);
    if (!matrix.length) return;
    const headerMap = headerIndexMap(matrix[0].map((cell) => cellAsProviderString(cell)));
    for (let i = 1; i < matrix.length; i += 1) {
      sheetStats[sheetName].rows += 1;
      const parsed = normalizeTxnSheetRow({
        sheetName,
        headerMap,
        cells: matrix[i],
        sourceSheetRole,
      });
      if (!parsed) continue;
      if (!parsed.ok) {
        parseProblems.push({ sheetName, row: i + 1, problems: parsed.problems, txnId: parsed.txnId || "" });
        continue;
      }
      if (!parsed.walletReference) {
        parseProblems.push({ sheetName, row: i + 1, problems: ["txn_id_required"] });
        continue;
      }
      if (seenTxn.has(parsed.walletReference)) {
        sheetStats[sheetName].duplicateTxnSkipped += 1;
        discardedDuplicates.push({
          txnId: parsed.walletReference,
          sheetName,
          keptFrom: seenTxn.get(parsed.walletReference).sheetName,
        });
        continue;
      }
      seenTxn.set(parsed.walletReference, parsed);
      sheetStats[sheetName].accepted += 1;
    }
  };

  for (const name of PRIMARY_TXN_SHEETS) processSheet(name, "primary");
  for (const name of DUPLICATE_TXN_SHEETS) processSheet(name, "duplicate_sheet");

  const transactions = [...seenTxn.values()];
  const sumByClass = Object.fromEntries(WALLET_CHARGE_CLASSES.map((key) => [key, "0.00"]));
  let deductions = 0;
  let refunds = 0;
  let recharges = 0;
  for (const row of transactions) {
    const absPaise = Math.round(Math.abs(Number(row.miles)) * 100);
    const classPaise = Math.round(Number(sumByClass[row.chargeClass] || 0) * 100) + absPaise;
    sumByClass[row.chargeClass] = (classPaise / 100).toFixed(2);
    if (row.transactionType === "deduction") deductions += absPaise;
    else if (row.transactionType === "credit") refunds += absPaise;
    else if (row.transactionType === "recharge") recharges += absPaise;
  }

  const opening = summary.openingBalance || "0.00";
  const summaryDeductions = summary.totalDeductions;
  const summaryRefunds = summary.totalRefunds;
  const summaryRecharges = summary.totalRecharges;
  const computedClosing = (
    (Math.round(Number(opening) * 100)
      + recharges
      + refunds
      - deductions) / 100
  ).toFixed(2);
  const closing = expectedClosing || computedClosing;
  const reconciliationDifference = (
    (Math.round(Number(opening) * 100)
      + Math.round(Number(summaryRecharges ?? (recharges / 100).toFixed(2)) * 100)
      + Math.round(Number(summaryRefunds ?? (refunds / 100).toFixed(2)) * 100)
      - Math.round(Number(summaryDeductions ?? (deductions / 100).toFixed(2)) * 100)
      - Math.round(Number(closing) * 100)) / 100
  ).toFixed(2);

  // Prefer unique-txn sums when summary floats (651.589999…) — still cross-check.
  const uniqueTxnDifference = (
    (Math.round(Number(opening) * 100) + recharges + refunds - deductions - Math.round(Number(closing) * 100)) / 100
  ).toFixed(2);

  const importRows = transactions.map((row) => ({
    walletReference: row.walletReference,
    transactionType: row.transactionType,
    amount: row.amount,
    awb: row.awbNumber || "",
    awbNumber: row.awbNumber || "",
    providerReference: row.providerReference || "",
    transactionDate: row.transactionDate || "",
    currency: "INR",
    // Never allow wallet observation to become final courier expense via this path.
    treatObservedWalletAsActual: false,
    verified: false,
    chargeClass: row.chargeClass,
    serviceReference: row.serviceReference || "",
    isFinalCourierExpense: false,
    observedCod: row.observedCod,
    timestampSemantics: row.timestamp?.timezoneSemantics || "missing",
  }));

  return {
    ok: parseProblems.length === 0,
    format: "delhivery_wallet_report_xlsx",
    sheetsPresent: sheetNames,
    supportedSheets: ["Summary", ...ALL_TXN_SHEETS],
    sheetStats,
    summary: {
      openingBalance: summary.openingBalance,
      totalRecharges: summary.totalRecharges,
      totalRefunds: summary.totalRefunds,
      totalDeductions: summary.totalDeductions,
      closingBalance: closing,
      computedClosingBalance: computedClosing,
    },
    reconciliation: {
      openingBalance: summary.openingBalance,
      recharge: (recharges / 100).toFixed(2),
      refunds: (refunds / 100).toFixed(2),
      deductions: (deductions / 100).toFixed(2),
      closingBalance: closing,
      uniqueTransactions: transactions.length,
      reconciliationDifference: uniqueTxnDifference,
      summarySheetDifference: reconciliationDifference,
      byChargeClass: sumByClass,
    },
    transactions,
    importRows,
    discardedDuplicates,
    parseProblems,
    providerFormatVerifiedGate: resolveFinanceProviderFormatVerified({}),
    inventsProviderApi: false,
    isFinalCourierExpense: false,
    gates: describeFinanceImportGates(),
  };
}

export function normalizeWalletTransactionRow(row = {}) {
  const problems = [];
  const walletReference = clean(row.walletReference || row.wallet_reference || row.reference || row.txnId || row.txn_id);
  const transactionType = clean(row.transactionType || row.transaction_type || row.type || "adjustment").toLowerCase();
  const amount = moneyText(row.amount, { allowNegative: true });
  if (!walletReference) problems.push("wallet_reference_required");
  if (!WALLET_TRANSACTION_TYPES.includes(transactionType)) problems.push("transaction_type_invalid");
  if (amount == null) problems.push("amount");
  const currency = assertSupportedCurrency(row);
  if (!currency.ok) problems.push(currency.code);
  // Manual JSON rows keep caller AWB as-is. Official XLSX parser already strips service refs.
  const awbNumber = clean(row.awb || row.awbNumber || row.awb_number);
  const serviceReference = clean(row.serviceReference || row.service_reference || "");
  const providerReference = clean(row.providerReference || row.provider_reference || serviceReference || "");
  const orderId = row.orderId || row.order_id ? Number(row.orderId || row.order_id) : null;
  const transactionDate = clean(row.transactionDate || row.transaction_date || "");
  if (transactionDate && !/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) problems.push("transaction_date");
  const protectedCheck = assertNotProtectedLiveBackfill({
    orderNumber: clean(row.orderNumber || row.order_number),
    awb: awbNumber,
    treatObservedWalletAsActual: row.treatObservedWalletAsActual === true,
  });
  if (!protectedCheck.ok) problems.push(protectedCheck.code);
  if (row.isFinalCourierExpense === true) {
    // Wallet deductions are never final invoiced courier expenses.
    problems.push("wallet_not_final_courier_expense");
  }
  if (problems.length) return { ok: false, problems };
  const chargeClass = clean(row.chargeClass || row.charge_class || "");
  // Service-only / recharge rows stay unmatched for operator review.
  const matchStatus = awbNumber
    ? "awb_linked"
    : (providerReference && !serviceReference && !clean(row.keepUnmatched) ? "provider_linked" : "unmatched");
  const forceUnmatched = row.forceUnmatched === true || Boolean(serviceReference) || chargeClass === "recharge";
  return {
    ok: true,
    row: {
      walletReference,
      transactionType,
      amount,
      awbNumber: awbNumber || null,
      orderId: Number.isFinite(orderId) ? orderId : null,
      providerReference: providerReference || null,
      matchStatus: forceUnmatched && !awbNumber ? "unmatched" : matchStatus,
      verified: row.verified === true,
      transactionDate: transactionDate || null,
      chargeClass: chargeClass || null,
      serviceReference: serviceReference || null,
      isFinalCourierExpense: false,
    },
  };
}

export function previewWalletImport(rows = [], { knownAwbs = [], knownWalletRefs = [] } = {}) {
  const knownAwb = new Set(knownAwbs.map(clean));
  const knownRefs = new Set(knownWalletRefs.map(clean));
  const seen = new Set();
  const results = (Array.isArray(rows) ? rows : []).map((raw, index) => {
    const parsed = normalizeWalletTransactionRow(raw);
    const errors = parsed.ok ? [] : [...parsed.problems];
    if (parsed.ok) {
      if (seen.has(parsed.row.walletReference) || knownRefs.has(parsed.row.walletReference)) {
        errors.push("duplicate_wallet_reference");
      }
      seen.add(parsed.row.walletReference);
      if (parsed.row.awbNumber && knownAwb.size && !knownAwb.has(parsed.row.awbNumber)) {
        errors.push("unknown_awb");
      }
    }
    return {
      row: index + 1,
      ok: errors.length === 0,
      errors,
      matchStatus: parsed.ok
        ? (errors.includes("duplicate_wallet_reference") ? parsed.row.matchStatus : parsed.row.matchStatus)
        : "rejected",
      normalized: parsed.ok ? parsed.row : null,
      chargeClass: parsed.ok ? parsed.row.chargeClass : null,
      isFinalCourierExpense: false,
    };
  });
  return {
    results,
    accepted: results.filter((item) => item.ok).length,
    rejected: results.filter((item) => !item.ok).length,
    unmatched: results.filter((item) => item.ok && item.matchStatus === "unmatched").length,
    posted: false,
    automaticImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
    providerFormatVerified: resolveFinanceProviderFormatVerified({}),
    inventsProviderApi: false,
    isFinalCourierExpense: false,
    gates: describeFinanceImportGates(),
  };
}

export const WALLET_REPORT_MAX_BYTES = 8 * 1024 * 1024;

const WALLET_REPORT_ALLOWED_MIME = Object.freeze([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/octet-stream",
  "application/zip",
]);

/**
 * Parse WalletReport-DD_MM_YYYY-HH_MM_SS.xlsx into a visible historical report date.
 * Never presented as a live provider balance.
 */
export function extractWalletReportDateFromFilename(filename = "") {
  const name = clean(filename);
  const match = name.match(/WalletReport-(\d{2})_(\d{2})_(\d{4})(?:-(\d{2})_(\d{2})_(\d{2}))?/i);
  if (!match) {
    return {
      sourceFilename: name || null,
      reportDateLabel: null,
      reportDateIso: null,
      reportGeneratedLocal: null,
      isHistoricalSnapshot: true,
      notLiveProviderBalance: true,
      balanceNote: "Historical wallet report snapshot — not a live Delhivery provider balance.",
    };
  }
  const [, dd, mm, yyyy, hh, mi, ss] = match;
  const reportDateIso = `${yyyy}-${mm}-${dd}`;
  const reportGeneratedLocal = hh != null ? `${reportDateIso} ${hh}:${mi}:${ss}` : reportDateIso;
  return {
    sourceFilename: name,
    reportDateLabel: reportGeneratedLocal,
    reportDateIso,
    reportGeneratedLocal,
    isHistoricalSnapshot: true,
    notLiveProviderBalance: true,
    balanceNote: "Historical wallet report snapshot — not a live Delhivery provider balance.",
  };
}

export function validateWalletReportUploadMeta({
  originalname = "",
  mimetype = "",
  size = 0,
} = {}) {
  const errors = [];
  const name = clean(originalname);
  if (!name) {
    errors.push({ code: "FILE_REQUIRED", message: "Downloaded Delhivery WalletReport XLSX is required." });
  } else if (!/\.xlsx$/i.test(name)) {
    errors.push({ code: "FILE_TYPE", message: "Only .xlsx WalletReport files are accepted." });
  }
  const mime = clean(mimetype).toLowerCase();
  if (mime && !WALLET_REPORT_ALLOWED_MIME.includes(mime) && !/\.xlsx$/i.test(name)) {
    errors.push({ code: "FILE_MIME", message: "Upload MIME type is not a valid Excel workbook." });
  }
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    errors.push({ code: "FILE_EMPTY", message: "Uploaded wallet workbook is empty." });
  } else if (bytes > WALLET_REPORT_MAX_BYTES) {
    errors.push({
      code: "FILE_TOO_LARGE",
      message: `WalletReport must be ${WALLET_REPORT_MAX_BYTES / (1024 * 1024)} MB or smaller.`,
    });
  }
  return { ok: errors.length === 0, errors };
}

export function validateWalletReportStructure(sheetNames = []) {
  const lower = (Array.isArray(sheetNames) ? sheetNames : []).map((name) => clean(name).toLowerCase());
  const errors = [];
  if (!lower.includes("summary")) {
    errors.push({ code: "SHEET_SUMMARY_MISSING", message: "Workbook must include a Summary sheet." });
  }
  const hasTxnSheet = ["deductions", "refunds", "recharges"].some((name) => lower.includes(name));
  if (!hasTxnSheet) {
    errors.push({
      code: "SHEET_TXN_MISSING",
      message: "Workbook must include Deductions, Refunds, or Recharges.",
    });
  }
  return { ok: errors.length === 0, errors, sheetNames: [...sheetNames] };
}

/**
 * Preview official WalletReport XLSX through existing wallet import preview.
 */
export async function previewOfficialWalletReport(input, deps = {}) {
  const parsed = await parseDelhiveryWalletReportXlsx(input, deps);
  const preview = previewWalletImport(parsed.importRows, {
    knownAwbs: deps.knownAwbs || [],
    knownWalletRefs: deps.knownWalletRefs || [],
  });
  const order108 = parsed.transactions.find((row) => row.awbNumber === DELHIVERY_PROTECTED_LIVE_AWB) || null;
  const awbMatched = preview.results.filter((item) => item.ok && item.matchStatus === "awb_linked").length;
  return {
    ...preview,
    report: {
      summary: parsed.summary,
      reconciliation: parsed.reconciliation,
      sheetStats: parsed.sheetStats,
      discardedDuplicates: parsed.discardedDuplicates.length,
      uniqueTransactions: parsed.reconciliation.uniqueTransactions,
      sheetsPresent: parsed.sheetsPresent,
    },
    chargeClasses: {
      freightManifested: parsed.reconciliation.byChargeClass.manifested_shipment,
      dto: parsed.reconciliation.byChargeClass.dto_deduction,
      protectVas: parsed.reconciliation.byChargeClass.protect_vas,
      ndrWhatsapp: parsed.reconciliation.byChargeClass.ndr_whatsapp,
      refund: parsed.reconciliation.byChargeClass.refund,
      recharge: parsed.reconciliation.byChargeClass.recharge,
    },
    awbMatched,
    duplicateCount: parsed.discardedDuplicates.length,
    uniqueTransactions: parsed.reconciliation.uniqueTransactions,
    order108Observation: order108
      ? {
        awb: order108.awbNumber,
        walletDeduction: order108.miles,
        observedCod: order108.observedCod,
        chargeClass: order108.chargeClass,
        isFinalCourierExpense: false,
        mutatesCourierExpense: false,
        mutatesCodStatus: false,
      }
      : null,
    parseOk: parsed.ok,
    parseProblems: parsed.parseProblems,
    format: parsed.format,
    isFinalCourierExpense: false,
  };
}

/**
 * Admin upload → preview only. Does not persist and does not flip global format gate.
 */
export async function previewOfficialWalletReportUpload(file, deps = {}) {
  const metaCheck = validateWalletReportUploadMeta({
    originalname: file?.originalname || file?.filename || deps.sourceFilename || "",
    mimetype: file?.mimetype || "",
    size: file?.size ?? file?.buffer?.length ?? 0,
  });
  if (!metaCheck.ok) {
    return {
      ok: false,
      code: metaCheck.errors[0]?.code || "WALLET_UPLOAD_INVALID",
      validationErrors: metaCheck.errors,
      persistEnabled: false,
      providerFormatVerified: false,
      posted: false,
      isFinalCourierExpense: false,
      gates: describeFinanceImportGates(),
    };
  }

  const filename = clean(file.originalname || file.filename || deps.sourceFilename || "WalletReport.xlsx");
  const reportDate = extractWalletReportDateFromFilename(filename);
  const buffer = file.buffer;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      ok: false,
      code: "FILE_EMPTY",
      validationErrors: [{ code: "FILE_EMPTY", message: "Uploaded wallet workbook is empty." }],
      reportDate,
      persistEnabled: false,
      providerFormatVerified: false,
      posted: false,
      isFinalCourierExpense: false,
      gates: describeFinanceImportGates(),
    };
  }

  let workbookPreview;
  try {
    workbookPreview = await previewOfficialWalletReport(buffer, {
      ...deps,
      sourceFilename: filename,
    });
  } catch (error) {
    return {
      ok: false,
      code: error?.code || "WALLET_REPORT_PARSE_FAILED",
      validationErrors: [{
        code: error?.code || "WALLET_REPORT_PARSE_FAILED",
        message: error?.message || "Unable to parse WalletReport workbook.",
      }],
      reportDate,
      persistEnabled: false,
      providerFormatVerified: false,
      posted: false,
      isFinalCourierExpense: false,
      gates: describeFinanceImportGates(),
    };
  }

  const structure = validateWalletReportStructure(workbookPreview.report?.sheetsPresent || []);
  const validationErrors = [
    ...(!structure.ok ? structure.errors : []),
    ...(workbookPreview.parseProblems || []).map((problem) => ({
      code: "ROW_PARSE",
      message: `Sheet ${problem.sheetName} row ${problem.row}: ${(problem.problems || []).join(", ")}`,
    })),
  ];

  return {
    ok: structure.ok && workbookPreview.parseOk !== false && validationErrors.length === 0,
    code: validationErrors.length ? (validationErrors[0].code || "WALLET_REPORT_INVALID") : "",
    validationErrors,
    reportDate,
    balanceNote: reportDate.balanceNote,
    sourceFilename: filename,
    // Preview-only: persistence and global format verification stay OFF.
    persistEnabled: false,
    // Explicitly do NOT enable global provider format verification (invoice/COD still unverified).
    providerFormatVerified: false,
    walletReportPreviewAccepted: structure.ok,
    posted: false,
    changesAccounts: false,
    marksPaid: false,
    isFinalCourierExpense: false,
    mutatesCourierExpense: false,
    mutatesCodStatus: false,
    accepted: workbookPreview.accepted,
    rejected: workbookPreview.rejected,
    unmatched: workbookPreview.unmatched,
    awbMatched: workbookPreview.awbMatched,
    duplicateCount: workbookPreview.duplicateCount,
    uniqueTransactions: workbookPreview.uniqueTransactions,
    reconciliation: workbookPreview.report?.reconciliation || null,
    summary: workbookPreview.report?.summary || null,
    chargeClasses: workbookPreview.chargeClasses || null,
    sheetStats: workbookPreview.report?.sheetStats || null,
    order108Observation: workbookPreview.order108Observation,
    results: workbookPreview.results,
    gates: workbookPreview.gates || describeFinanceImportGates(),
    inventsProviderApi: false,
    format: workbookPreview.format,
  };
}

export async function persistWalletImport(query, rows = [], deps = {}) {
  const allowed = assertFinanceImportPersistAllowed(deps);
  if (!allowed.ok) {
    return { ok: false, code: allowed.code, inserted: 0, providerFormatVerified: false, message: allowed.message };
  }
  const preview = previewWalletImport(rows, deps);
  if (typeof query !== "function") {
    return { ok: false, code: "QUERY_REQUIRED", preview, inserted: 0 };
  }
  return withFinanceImportTransaction(query, deps, async (txQuery) => {
    const batchResult = await txQuery(
      `INSERT INTO delhivery_finance_import_batches
      (batch_type, source_filename, row_count, accepted_count, rejected_count, provider_format_verified, actor_admin_id)
     VALUES ('wallet', ?, ?, ?, ?, 0, ?)`,
      [
        clean(deps.sourceFilename || "wallet-import"),
        preview.results.length,
        preview.accepted,
        preview.rejected,
        deps.adminId || null,
      ]
    );
    const batchId = Number(batchResult?.insertId || 0);
    let inserted = 0;
    const duplicates = [];
    for (const item of preview.results) {
      if (!item.ok || !item.normalized) continue;
      const row = item.normalized;
      try {
        await txQuery(
          `INSERT INTO delhivery_wallet_transactions
          (wallet_reference, transaction_type, amount, awb_number, order_id, provider_reference, match_status, verified, import_batch_id, transaction_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.walletReference,
            row.transactionType,
            row.amount,
            row.awbNumber,
            row.orderId,
            row.providerReference,
            row.matchStatus,
            row.verified ? 1 : 0,
            batchId || null,
            row.transactionDate,
          ]
        );
        inserted += 1;
      } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
          duplicates.push(row.walletReference);
          continue;
        }
        throw error;
      }
    }
    return {
      ok: true,
      code: "",
      batchId,
      inserted,
      duplicates,
      preview,
      posted: false,
      changesAccounts: false,
      marksPaid: false,
      isFinalCourierExpense: false,
      providerFormatVerified: true,
    };
  });
}

export async function listWalletTransactions(query, filter = {}) {
  const rows = await query(
    `SELECT id, wallet_reference, transaction_type, amount, awb_number, order_id, provider_reference,
            match_status, verified, import_batch_id, transaction_date, created_at
       FROM delhivery_wallet_transactions
      WHERE (? = '' OR match_status = ?)
        AND (? = '' OR transaction_type = ?)
        AND (? = '' OR awb_number = ?)
      ORDER BY id DESC
      LIMIT ?`,
    [
      clean(filter.matchStatus),
      clean(filter.matchStatus),
      clean(filter.transactionType),
      clean(filter.transactionType),
      clean(filter.awb),
      clean(filter.awb),
      Math.min(500, Math.max(1, Number(filter.limit) || 200)),
    ]
  );
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row.id,
    walletReference: row.wallet_reference,
    transactionType: row.transaction_type,
    amount: row.amount,
    awbNumber: row.awb_number || "",
    orderId: row.order_id || null,
    providerReference: row.provider_reference || "",
    matchStatus: row.match_status,
    verified: Boolean(row.verified),
    importBatchId: row.import_batch_id || null,
    transactionDate: row.transaction_date,
    createdAt: row.created_at,
    unmatched: row.match_status === "unmatched",
    isFinalCourierExpense: false,
  }));
}

export function exportWalletCsv(rows = []) {
  return toCsv(
    ["walletReference", "transactionType", "amount", "awbNumber", "orderId", "providerReference", "matchStatus", "verified", "transactionDate"],
    rows
  );
}
