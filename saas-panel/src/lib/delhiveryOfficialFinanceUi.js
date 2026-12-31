const INVOICE_FILES = [
  { key: "csv", label: "Invoice CSV", accept: ".csv", required: true },
  { key: "pdf", label: "Invoice PDF", accept: ".pdf", required: false },
];

export const OFFICIAL_FINANCE_CONTROLS = [
  { kind: "domestic_invoice", label: "Official Domestic Invoice", files: INVOICE_FILES },
  { kind: "communication_vas", label: "Official Communication VAS", files: INVOICE_FILES },
  { kind: "protect_vas", label: "Official Protect VAS", files: INVOICE_FILES },
  {
    kind: "credit_debit_note",
    label: "Credit / Debit Notes",
    files: [
      { key: "pdf", label: "Credit note PDF", accept: ".pdf", required: true },
      { key: "wallet", label: "WalletReport for overlap check", accept: ".xlsx", required: false },
    ],
  },
  {
    kind: "cod_remittance",
    label: "Official COD Remittance ZIP/CSV",
    files: [{ key: "file", label: "Remittance ZIP or CSV", accept: ".zip,.csv", required: true }],
  },
  { kind: "wallet_report", label: "Official WalletReport", files: [{ key: "file", label: "WalletReport XLSX", accept: ".xlsx", required: true }] },
  { kind: "bank_reconciliation", label: "Bank Credit Reconciliation", files: [] },
];

export const EMPTY_REMITTANCE = { remittanceId: "", remittanceDate: "", transactionId: "", amount: "", providerStatus: "" };

export const REMITTANCE_FIELDS = [
  { key: "remittanceId", label: "Remittance ID", type: "text" },
  { key: "remittanceDate", label: "Remittance date", type: "date" },
  { key: "transactionId", label: "Transaction ID", type: "text" },
  { key: "amount", label: "Remittance amount", type: "text" },
  { key: "providerStatus", label: "Provider status", type: "text" },
];

const LABELS = {
  reconciled: "Reconciled",
  reconciled_with_rounding: "Reconciled with rounding difference",
  mismatch: "Mismatch",
  pdf_missing: "PDF not supplied",
  short_excess_adjustment: "Short and excess adjustment",
  lost_shipment_commercial_credit: "Lost shipment commercial credit",
  unclassified_credit: "Unclassified credit",
  possible_match: "Possible match, identity not verified",
  verified_match: "Verified match",
  no_wallet_overlap: "No overlapping wallet credit",
  wallet_not_checked: "Wallet not checked",
  remitted: "Remitted by provider",
  provider_status_unconfirmed: "Provider status not confirmed",
  unknown: "Unknown",
  unverified: "Unverified",
  pending_reconciliation: "Pending reconciliation",
  bank_verified: "Bank verified",
  candidate_match_unverified: "Reference and amount match, bank credit unverified",
  verified_bank_settlement: "Verified bank settlement",
  unmatched_bank_credit: "No matching bank credit",
  amount_mismatch: "Amount mismatch",
  invalid: "Invalid input",
  including_gst: "including GST",
  excluding_gst: "excluding GST",
  same_amount: "same amount",
  claim_note: "claim note",
  memo_number_in_wallet_transaction: "memo number in wallet transaction",
  verified_link: "verified link",
  unknown_awb: "AWB not found",
  partial_settlement: "Less than COD due",
  bank_verification_pending: "Awaiting bank verification",
  bank_amount_mismatch: "Bank credit amount differs from the remittance amount.",
  bank_credit_unverified: "Bank credit is operator-entered and has not been verified.",
  matched: "Matched",
  unmatched: "Unmatched",
};

export function financeLabel(value) {
  if (!value) return "Not supplied";
  return LABELS[value] || String(value).replace(/_/g, " ");
}

export function describeFinanceErrors(source) {
  const list = Array.isArray(source?.validationErrors) ? source.validationErrors : [];
  const messages = list.map((item) => (typeof item === "string" ? item : item?.message || item?.code)).filter(Boolean);
  if (!messages.length && source instanceof Error) messages.push(source.message || "Preview failed.");
  return messages;
}

export function describeFinanceWarning(warning) {
  if (warning?.code !== "METADATA_MISSING") return warning?.message || "";
  return REMITTANCE_FIELDS.reduce((out, f) => out.replace(new RegExp(`\\b${f.key}\\b`, "g"), f.label.toLowerCase()), warning.message);
}

const sessionKey = (p) => `${p.kind}|${p.document?.reference || p.files?.csvSha256 || ""}`;

/** Keeps the latest valid preview of each document. */
export function collectSessionPreviews(history = [], preview) {
  if (!preview?.valid || preview.kind === "bank_reconciliation") return history;
  return [...history.filter((p) => sessionKey(p) !== sessionKey(preview)), preview];
}

export function describeFilenames(files = {}) {
  return Object.values(files).filter(Boolean).map((file) => file.name).join(", ");
}

export function canPreviewOfficial(control, files = {}) {
  return control.files.every((slot) => !slot.required || Boolean(files[slot.key]));
}

export function invoiceTotalRows(preview) {
  const csv = preview?.totals?.csv;
  const pdf = preview?.totals?.pdf;
  if (!csv && !pdf) return [];
  const rates = preview?.document?.pdf?.gstRates || {};
  const differences = preview?.reconciliation?.differences || {};
  return [[preview?.note ? "Sub total" : "Taxable", "taxable"], ["CGST", "cgst"], ["SGST/UTGST", "sgst"], ["IGST", "igst"], ["Total GST", "gst"], ["Total", "total"]]
    .map(([label, key]) => ({
      label,
      rate: rates[key] != null ? `${rates[key]}%` : null,
      csv: csv?.[key] ?? null,
      pdf: pdf?.[key] ?? null,
      difference: differences[key] ?? null,
    }));
}

export function describeRounding(item) {
  const where = item.scope === "row" ? `Row ${item.row}` : "Invoice";
  const basis = item.scope === "row" ? `source ${item.expected}, computed ${item.actual}` : `PDF ${item.expected}, CSV ${item.actual}`;
  return `${where} ${item.field.toUpperCase()}: ${basis}, difference ${item.difference}`;
}

export function describeDuplicates(duplicates) {
  if (!duplicates) return "";
  const scope = duplicates.storageChecked ? "checked in this file and stored records" : "checked in this input only";
  return duplicates.count ? `${duplicates.count} duplicate${duplicates.count === 1 ? "" : "s"} found (${scope})` : `No duplicates found (${scope})`;
}

export function financeReportGroups(report) {
  if (!report?.expenses) return [];
  const { expenses: e, credits: c, walletMovements: w, codSettlements: s } = report;
  return [
    { title: "Expenses", note: "Rounding is the PDF total minus the CSV total. It is shown for review only.", rows: [["Freight", e.freight], ["RTO", e.rto], ["Reverse", e.reverse], ["Other charges", e.otherCharges], ["Communication VAS", e.communicationVas], ["Protect VAS", e.protectVas], ["GST", e.gst], ["Rounding (PDF minus CSV)", e.roundingDifference]] },
    { title: "Credits", rows: [["Short and excess", c.shortExcessAdjustment], ["Lost shipment", c.lostShipmentCommercial], ["Unclassified", c.unclassified], ["Total credits", c.total]] },
    { title: "Wallet movements", note: w.available ? "Excluded from expenses" : "No wallet data in this preview", rows: w.available ? [["Deductions", w.deductions], ["Credits", w.credits], ["Recharge", w.recharge]] : [] },
    { title: "COD settlements", rows: [["Provider remittance", s.providerRemitted], ["Bank verified", s.bankVerified], ["Pending reconciliation", s.pendingReconciliation]] },
  ];
}

const toPaise = (value) => {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? "0"));
  if (!match) return 0;
  return (match[1] ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] || "").padEnd(2, "0")));
};
const fromPaise = (paise) => `${paise < 0 ? "-" : ""}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, "0")}`;

/** Combines valid previews in this session. Each document counts once. */
export function combineFinanceReports(previews = []) {
  const seen = new Set();
  const usable = previews.filter((preview) => {
    if (!preview?.valid || !preview.report || preview.kind === "bank_reconciliation") return false;
    const key = sessionKey(preview);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!usable.length) return null;
  const sum = (group) => {
    const out = {};
    for (const [key, value] of Object.entries(usable[0].report[group])) {
      out[key] = typeof value === "string" ? fromPaise(usable.reduce((total, p) => total + toPaise(p.report[group][key]), 0)) : value;
    }
    return out;
  };
  const wallet = usable.map((p) => p.report.walletMovements).find((w) => w.available) || usable[0].report.walletMovements;
  return { documents: usable.length, expenses: sum("expenses"), credits: sum("credits"), walletMovements: wallet, codSettlements: sum("codSettlements") };
}

export function remittanceFromPreview(preview) {
  if (preview?.kind !== "cod_remittance" || !preview.valid) return null;
  const meta = preview.metadata || {};
  return Object.fromEntries(Object.keys(EMPTY_REMITTANCE).map((key) => [key, meta[key] || ""]));
}

const GST_COLUMNS = [["CGST", "cgst"], ["SGST/UTGST", "sgst"], ["IGST", "igst"], ["GST", "gst"]];

export function previewColumns(kind) {
  const match = [["Match", "matchStatus"], ["Order", "orderNumber"], ["Issues", "issues"]];
  if (kind === "domestic_invoice") return [["Row", "row"], ["AWB", "awb"], ["Provider order", "providerOrderId"], ["Status", "status"], ["Pickup date", "pickupDate"], ["Freight", "freight"], ["RTO", "rto"], ["Reverse", "reverse"], ["Other", "other"], ["Taxable", "taxable"], ...GST_COLUMNS, ["Total", "total"], ...match];
  if (kind === "communication_vas" || kind === "protect_vas") return [["Row", "row"], ["AWB", "awb"], ["Message ID", "messageId"], ["Channel", "channel"], ["Date", "txnDate"], ["VAS charge", "chargeVas"], ["Gross", "taxable"], ...GST_COLUMNS, ["Total", "total"], ["Row rounding", "rowRounding"], ...match];
  if (kind === "cod_remittance") return [["Row", "row"], ["AWB", "awb"], ["Provider order", "providerOrderId"], ["Remittance", "remittanceId"], ["Transaction ID", "transactionId"], ["COD", "codAmount"], ["Deduction", "deduction"], ["Payable", "amountPayable"], ["COD due", "expectedCodDue"], ["Check", "discrepancyCode"], ["Settlement", "settlementStatus"], ...match];
  if (kind === "bank_reconciliation") return [["Bank reference", "bankReference"], ["Amount", "amount"], ["Date", "creditDate"], ["Issues", "issues"]];
  if (kind === "wallet_report") return [["Row", "row"], ["Reference", "walletReference"], ["Type", "transactionType"], ["Amount", "amount"], ["AWB", "awbNumber"], ["Match", "matchStatus"], ["Issues", "issues"]];
  return [["AWB", "awb"], ...match];
}

const LABELLED = new Set(["settlementStatus", "discrepancyCode", "matchStatus"]);

export function previewCell(row, key) {
  const value = row[key];
  if (value == null || value === "") return null;
  return LABELLED.has(key) ? financeLabel(value) : String(value);
}

export function isNonZero(value) {
  return toPaise(value) !== 0;
}

export const EMPTY_ROW_FILTER = { search: "", match: "", issuesOnly: false };

/** Attaches the validation, rounding and matching issues of each row. */
export function previewRowsWithIssues(preview) {
  const byRow = new Map();
  const add = (row, text) => {
    if (row == null) return;
    byRow.set(row, [...(byRow.get(row) || []), text]);
  };
  for (const error of preview?.validationErrors || []) add(error.row, error.message);
  for (const item of preview?.roundingDiscrepancies || []) add(item.row, `Rounding ${item.difference}`);
  for (const item of preview?.duplicates?.items || []) if (item.scope === "existing") add(item.row, "Already imported on another document");
  const unmatchedBank = new Set((preview?.unmatchedBankCredits || []).map((c) => c.bankReference));
  return (preview?.rows || []).map((row) => {
    const issues = [...(byRow.get(row.row) || [])];
    if (row.protection) issues.push(`Protected (${row.protection})`);
    if (["partial_settlement", "amount_mismatch"].includes(row.discrepancyCode)) issues.push(financeLabel(row.discrepancyCode));
    if (row.bankReference && unmatchedBank.has(row.bankReference)) issues.push("Unmatched bank credit");
    if (row.bankReference && row.bankReference === preview.remittance?.transactionId && preview.result?.matchStatus === "amount_mismatch") {
      issues.push(`Amount mismatch ${preview.result.difference}`);
    }
    return { ...row, issues: issues.join("; ") };
  });
}

export function filterPreviewRows(rows = [], filter = EMPTY_ROW_FILTER) {
  const search = String(filter.search || "").trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.match && row.matchStatus !== filter.match) return false;
    if (filter.issuesOnly && !row.issues) return false;
    if (!search) return true;
    return ["awb", "orderNumber", "providerOrderId", "messageId", "channel", "status", "bankReference"]
      .some((key) => String(row[key] ?? "").toLowerCase().includes(search));
  });
}

export const EMPTY_SESSION_FILTER = { kind: "", from: "", to: "", issuesOnly: false };

export function filterSessionPreviews(previews = [], filter = EMPTY_SESSION_FILTER) {
  return previews.filter((p) => {
    const date = p.document?.date || "";
    if (filter.kind && p.kind !== filter.kind) return false;
    if ((filter.from || filter.to) && !date) return false;
    if (filter.from && date < filter.from) return false;
    if (filter.to && date > filter.to) return false;
    if (filter.issuesOnly && !p.roundingDiscrepancies?.length && !p.warnings?.length && !p.awbMatch?.unmatchedCount) return false;
    return true;
  });
}

/** Invoice-wise GST breakup for the session. */
export function sessionDocumentRows(previews = []) {
  return previews.map((p) => {
    const csv = p.totals?.csv || null;
    const pdf = p.totals?.pdf || null;
    const basis = pdf || csv || {};
    return {
      key: sessionKey(p),
      kind: OFFICIAL_FINANCE_CONTROLS.find((c) => c.kind === p.kind)?.label || p.kind,
      reference: p.document?.reference || null,
      date: p.document?.date || null,
      basis: pdf ? "PDF" : "CSV",
      taxable: basis.taxable ?? null,
      cgst: basis.cgst ?? null,
      sgst: basis.sgst ?? null,
      igst: basis.igst ?? null,
      gst: basis.gst ?? null,
      total: basis.total ?? basis.amountPayable ?? null,
      csvTotal: csv?.total ?? csv?.amountPayable ?? null,
      difference: p.reconciliation?.totalDifference ?? null,
      status: financeLabel(p.reconciliation?.status || p.walletOverlap?.status || p.settlement?.settlementStatus),
    };
  });
}

export const SESSION_COLUMNS = [["Type", "kind"], ["Document", "reference"], ["Date", "date"], ["Basis", "basis"], ["Taxable", "taxable"], ...GST_COLUMNS, ["Total", "total"], ["CSV total", "csvTotal"], ["PDF minus CSV", "difference"], ["Status", "status"]];

function csvCell(value) {
  let text = String(value ?? "");
  // Keep provider text from running as a spreadsheet formula. Signed amounts stay numeric.
  if (!/^-?\d+(\.\d+)?$/.test(text) && /^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const toCsv = (lines) => `${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r\n`;

function reportLines(report) {
  const groups = financeReportGroups(report);
  if (!groups.length) return [];
  return [["Group", "Category", "Amount"], ...groups.flatMap((g) => g.rows.map(([label, value]) => [g.title, label, value]))];
}

export function buildPreviewCsv(preview, rows = previewRowsWithIssues(preview)) {
  const lines = [
    ["Preview only. Nothing was saved, posted or settled."],
    ["Document", preview.document?.reference, "Date", preview.document?.date, "Type", preview.kind],
    ["Validation", preview.valid ? "Passed" : "Failed", "Errors", preview.validationErrorCount ?? (preview.validationErrors || []).length],
  ];
  if (preview.reconciliation) lines.push(["Reconciliation", financeLabel(preview.reconciliation.status), "PDF minus CSV total", preview.reconciliation.totalDifference]);
  if (preview.note) lines.push(["Classification", financeLabel(preview.note.classification), "Referenced document", preview.note.referencedDocument, "Reason", preview.note.reason]);
  if (preview.walletOverlap) {
    lines.push(["Wallet overlap", financeLabel(preview.walletOverlap.status), "Final match", preview.walletOverlap.finalMatch]);
    for (const c of preview.walletOverlap.candidates) lines.push(["Wallet candidate", c.walletReference, c.amount, c.transactionDate, c.awb, c.basis.map(financeLabel).join("; ")]);
  }
  if (preview.settlement) {
    const m = preview.metadata || {};
    lines.push(["Transaction ID", m.transactionId, "Provider status", m.providerStatus, "COD amount", preview.totals.csv.codAmount, "Amount payable", preview.totals.csv.amountPayable, "Deduction", preview.totals.csv.deduction]);
    lines.push(["Provider remittance", financeLabel(preview.settlement.providerRemittanceStatus), "Verified bank receipt", preview.settlement.verifiedBankReceipt, "COD settlement", financeLabel(preview.settlement.settlementStatus)]);
  }
  if (preview.result) {
    lines.push(["Transaction ID", preview.remittance.transactionId, "Amount", preview.remittance.amount, "Evidence", financeLabel(preview.result.evidenceStatus), "Difference", preview.result.difference, "Verified bank receipt", preview.result.verifiedBankReceipt, "COD settlement", financeLabel(preview.result.settlementStatus)]);
  }
  if (preview.kind !== "cod_remittance" && (preview.totals?.csv || preview.totals?.pdf)) {
    lines.push([], ["Totals", "GST rate", "CSV", "PDF", "PDF minus CSV"]);
    for (const r of invoiceTotalRows(preview)) lines.push([r.label, r.rate, r.csv, r.pdf, r.difference]);
  }
  if (preview.validationErrors?.length) {
    lines.push([], ["Validation error", "Message"]);
    for (const e of preview.validationErrors) lines.push([e.code, e.message]);
  }
  if (preview.warnings?.length) {
    lines.push([], ["Warning", "Message"]);
    for (const w of preview.warnings) lines.push([w.code, describeFinanceWarning(w)]);
  }
  if (preview.roundingDiscrepancies?.length) {
    lines.push([], ["Rounding scope", "Field", "Row", "Stated (PDF or source)", "Compared (CSV or computed)", "Difference"]);
    for (const d of preview.roundingDiscrepancies) lines.push([d.scope, d.field, d.row, d.expected, d.actual, d.difference]);
  }
  const columns = previewColumns(preview.kind);
  const total = (preview.rows || []).length;
  lines.push([], [`Rows exported: ${rows.length} of ${total}`], columns.map(([label]) => label));
  for (const row of rows) lines.push(columns.map(([, key]) => previewCell(row, key)));
  lines.push([], ...reportLines(preview.report));
  return toCsv(lines);
}

export function buildSessionCsv(previews = []) {
  const lines = [["Preview only. Nothing was saved, posted or settled."], SESSION_COLUMNS.map(([label]) => label)];
  for (const row of sessionDocumentRows(previews)) lines.push(SESSION_COLUMNS.map(([, key]) => row[key]));
  lines.push([], ...reportLines(combineFinanceReports(previews)));
  return toCsv(lines);
}

export function previewExportName(preview) {
  const ref = String(preview?.document?.reference || "preview").replace(/[^A-Za-z0-9_-]+/g, "-");
  return `delhivery-${String(preview?.kind || "finance").replace(/_/g, "-")}-${ref}.csv`;
}

function previewIdentity(preview = {}) {
  return String(preview?.document?.reference || preview?.note?.memoNumber || preview?.sourceFilename || "").replace(/\.xlsx$/i, "");
}

function manifestEntryForPreview(status = {}, preview = null) {
  const manifest = status?.officialFinancePilotManifest || status?.officialFinancePilot?.officialFinancePilotManifest || [];
  if (!preview || !manifest.length) return null;
  const identity = previewIdentity(preview);
  return manifest.find((entry) => {
    if (entry.kind !== preview.kind || entry.identity !== identity) return false;
    if (entry.csvSha256 && preview.files?.csvSha256 !== entry.csvSha256) return false;
    if (entry.pdfSha256 && preview.files?.pdfSha256 !== entry.pdfSha256) return false;
    if (entry.fileSha256 && preview.files?.fileSha256 !== entry.fileSha256 && preview.files?.walletSha256 !== entry.fileSha256) return false;
    return true;
  }) || null;
}

export function describeOfficialFinancePilotReadiness(status = {}, preview = null) {
  const pilot = status?.officialFinancePilot || status || {};
  const runtime = pilot.officialFinancePilotRuntimeEnabled === true || status?.officialFinancePilotRuntimeEnabled === true;
  const closed = pilot.officialFinancePilotGateClosed === true || status?.officialFinancePilotGateClosed === true;
  const execution = (pilot.officialFinancePilotExecutionEnabled === true || status?.officialFinancePilotExecutionEnabled === true) && !closed;
  const invoice = pilot.officialFinancePilotInvoice || status?.officialFinancePilotInvoice || "EPL26522705";
  const manifest = pilot.officialFinancePilotManifest || status?.officialFinancePilotManifest || [];
  const entry = manifestEntryForPreview({ ...status, officialFinancePilotManifest: manifest }, preview);
  const matchesInvoice = preview?.kind === "domestic_invoice" && preview?.document?.reference === invoice;
  const matchesHashes = Boolean(preview?.files?.csvSha256 && preview?.files?.pdfSha256
    && preview.files.csvSha256 === (pilot.officialFinancePilotCsvSha256 || status?.officialFinancePilotCsvSha256)
    && preview.files.pdfSha256 === (pilot.officialFinancePilotPdfSha256 || status?.officialFinancePilotPdfSha256));
  const matchesAuthorizedDocument = Boolean(entry || (matchesInvoice && matchesHashes));
  return {
    invoice,
    runtimeEnabled: runtime,
    gateClosed: closed,
    executionEnabled: execution,
    matchesAuthorizedDocument,
    confirmAllowed: execution && matchesAuthorizedDocument && preview?.duplicates?.documentAlreadyImported !== true,
    summary: `Official finance import ${execution ? "ready" : "OFF"} for the approved document manifest. Preserved invoice ${invoice} batch ${pilot.officialFinancePilotPreservedBatchId || status?.officialFinancePilotPreservedBatchId || 1}. Runtime ${runtime ? "ON" : "OFF"}. Kill-switch ${closed ? "CLOSED" : "open"}. Admin allowlist ${(pilot.officialFinancePilotAdminAllowlistConfigured === true || status?.officialFinancePilotAdminAllowlistConfigured === true) ? "configured" : "missing"}. Global persist remains OFF. Provider format remains unverified. Accounts posting and automatic settlement stay OFF.`,
  };
}
