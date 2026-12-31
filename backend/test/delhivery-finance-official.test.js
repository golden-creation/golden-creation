/** Official Delhivery finance formats. Synthetic fixtures only. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import express from "express";
import { PDFDocument, StandardFonts } from "pdf-lib";

import {
  createOfficialFinanceHandlers,
  officialFinanceUploadMiddleware,
  requireFinanceAccess,
} from "../controllers/delhivery-admin.controller.js";
import { auditModule, isCriticalAudit } from "../services/admin-audit.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import { buildFinanceCategoryReport, buildFinanceDashboard } from "../services/delhivery-finance-dashboard.js";
import {
  extractPdfTextItems,
  extractSingleCsvFromZip,
  FINANCE_FILE_MAX_BYTES,
  normalizeProviderAwb,
  parseFinanceCsv,
  unwrapProviderText,
} from "../services/delhivery-finance-files.js";
import {
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
  DELHIVERY_PROTECTED_LIVE_AWB,
} from "../services/delhivery-finance-guards.js";
import {
  fingerprintOfficialPreview,
  matchCreditNoteToWallet,
  previewOfficialBankReconciliation,
  previewOfficialFinanceDocument as preview,
} from "../services/delhivery-finance-official.js";
import { buildOfficialLedgerRows, summarizeOfficialLedger } from "../services/delhivery-finance-official-ledger.js";
import { createOfficialFinanceContext, loadOfficialFinanceTotals, persistOfficialFinanceDocument } from "../services/delhivery-finance-official-store.js";
import { normalizeInvoiceRow } from "../services/delhivery-invoice-import.js";
import { previewOfficialWalletReportUpload } from "../services/delhivery-wallet-reconciliation.js";
import * as fx from "./delhivery-official-finance-fixtures.js";

const codes = (result) => result.validationErrors.map((e) => e.code);
const context = (known = [1, 2, 3, 4, 5], extra = {}) => ({
  lookupShipments: async (awbs) => ({
    available: true,
    shipments: Object.fromEntries(known.map((n) => [fx.AWB(n), { orderId: 900 + n, orderNumber: String(900 + n), codDue: "500.00", paymentMethod: "Full COD" }])
      .filter(([awb]) => awbs.includes(awb))),
  }),
  ...extra,
});

test("official format support leaves every finance gate off", async () => {
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  const result = await preview("domestic_invoice", { csv: fx.domesticCsv() });
  for (const key of ["persistEnabled", "providerFormatVerified", "posted", "changesAccounts", "marksPaid", "providerRequest"]) assert.equal(result[key], false);
  const stored = await persistOfficialFinanceDocument("domestic_invoice", {}, {}, { runInTransaction: () => { throw new Error("must not run"); } });
  assert.equal(stored.code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal(process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED || "", "");
});

test("provider-quoted AWBs unwrap without evaluating formulas", () => {
  assert.equal(normalizeProviderAwb(`="${fx.AWB(1)}"`).value, fx.AWB(1));
  assert.equal(normalizeProviderAwb(`'${fx.AWB(1)}`).value, fx.AWB(1));
  for (const bad of ["=1+1", '=HYPERLINK("http://x")', '="1"&"2"', "+123", "@SUM(A1)", '="=cmd"', "-cmd"]) {
    assert.equal(unwrapProviderText(bad).code, "formula_rejected", bad);
  }
  assert.equal(normalizeProviderAwb("9.999E+13").code, "awb_scientific_notation");
  assert.equal(normalizeProviderAwb("").code, "awb_required");
});

test("domestic invoice reconciles charges, GST and PDF totals", async () => {
  const r = await preview("domestic_invoice", { csv: fx.domesticCsv(), pdf: await fx.domesticPdf() }, {}, context([1, 2]));
  assert.equal(r.valid, true, JSON.stringify(r.validationErrors));
  const t = r.totals.csv;
  assert.deepEqual([t.freight, t.rto, t.reverse, t.other, t.taxable, t.cgst, t.sgst, t.igst, t.gst, t.total],
    ["200.00", "50.00", "100.00", "50.00", "400.00", "36.00", "36.00", "0.00", "72.00", "472.00"]);
  assert.deepEqual(t.surcharges, { charge_DPH: "30.00", charge_LM: "15.00", charge_PEAK: "5.00" });
  assert.equal(r.reconciliation.status, "reconciled");
  assert.equal(r.document.date, "2026-01-15");
  assert.deepEqual(r.awbMatch.matched, [fx.AWB(1), fx.AWB(2)]);
  assert.deepEqual(r.awbMatch.unmatched, [fx.AWB(3)]);
  assert.equal(r.rows[2].reviewOnly, true);
  assert.equal(r.walletUsedAsExpense, false);
  assert.doesNotMatch(JSON.stringify(r), /IFSC|000011112222|Synthetic item/);
});

test("RTO rows keep forward and RTO as separate charges counted once", async () => {
  const r = await preview("domestic_invoice", { csv: fx.domesticCsv() });
  const rto = r.charges.filter((c) => c.awb === fx.AWB(1));
  assert.deepEqual(rto.map((c) => [c.chargeType, c.amount]), [["forward", "50.00"], ["rto", "50.00"], ["other:dph", "10.00"]]);
  assert.equal(rto[1].identity, `EPLTEST0001|rto|${fx.AWB(1)}`);
  assert.equal(new Set(r.charges.map((c) => c.identity)).size, r.charges.length);
  assert.equal(r.reconciliation.status, "pdf_missing");
  assert.equal(r.document.date, null);
});

test("domestic invoice rejects bad arithmetic, GST, duplicates and mismatched PDFs", async () => {
  const run = async (over, pdf) => codes(await preview("domestic_invoice", { csv: fx.domesticCsv([fx.domesticRow({ awb: fx.AWB(1), dl: 10000, ...over })]), pdf }));
  assert.ok((await run({ gross_amount: "90.00" })).includes("charges_mismatch"));
  assert.ok((await run({ total_amount: "118.01" })).includes("row_total_mismatch"));
  assert.ok((await run({ IGST: "1.00", total_amount: "119.00" })).includes("gst_breakdown_mixed"));
  assert.ok((await run({ CGST: "8.00", total_amount: "117.00" })).includes("gst_split_mismatch"));
  assert.ok((await run({ charge_DL: "" })).includes("amount_invalid"));
  assert.ok((await run({ charge_DL: "-5.00" })).includes("amount_invalid"));
  assert.ok((await run({ charge_DL: "1.005" })).includes("amount_invalid"));
  assert.ok((await run({ order_id: "=cmd|x" })).includes("formula_rejected"));
  assert.ok((await run({ CGST: "5.00", "SGST/UGST": "5.00", total_amount: "110.00" }, await fx.domesticPdf({ sub: "100.00", half: "9.00", total: "118.00" }))).includes("gst_rate_mismatch"));
  assert.ok((await run({}, await fx.domesticPdf({ sub: "100.00", half: "9.01", total: "118.02" }))).includes("invoice_cgst_mismatch"));
  assert.ok((await run({}, await fx.domesticPdf({ number: "EPLTEST0002", sub: "100.00", half: "9.00", total: "118.00" }))).includes("invoice_number_mismatch"));
  assert.ok((await run({}, await fx.domesticPdf({ sub: "100.00", half: "9.00", total: "120.00" }))).includes("pdf_total_mismatch"));

  const rows = fx.domesticRows();
  const dup = await preview("domestic_invoice", { csv: fx.domesticCsv([rows[0], rows[0]]) });
  assert.equal(dup.duplicates.count, 1);
  assert.equal(dup.totals.csv.taxable, "110.00");
  const mixed = await preview("domestic_invoice", { csv: fx.domesticCsv([rows[0], { ...rows[1], serial_number: "EPLTEST0009" }]) });
  assert.ok(codes(mixed).includes("mixed_invoice_references"));
  const known = await preview("domestic_invoice", { csv: fx.domesticCsv() }, {}, context([1], {
    findExisting: async () => ({ checked: true, exists: true }),
    findExistingCharges: async () => [{ row: 1, identity: "x" }],
  }));
  assert.deepEqual(codes(known), ["duplicate_invoice", "duplicate_charge"]);
  assert.equal(known.duplicates.count, 2);
});

test("IGST domestic invoices reconcile", async () => {
  const row = fx.domesticRow({ awb: fx.AWB(1), dl: 10000, IGST: "18.00", CGST: "0.00", "SGST/UGST": "0.00" });
  const r = await preview("domestic_invoice", { csv: fx.domesticCsv([row]), pdf: await fx.domesticPdf({ sub: "100.00", half: null, igst: "18.00", total: "118.00" }) });
  assert.equal(r.valid, true, JSON.stringify(r.validationErrors));
  assert.equal(r.totals.pdf.igst, "18.00");
});

test("communication VAS keeps several messages per AWB and records rounding separately", async () => {
  const r = await preview("communication_vas", { csv: fx.vasCsv(fx.commRows()), pdf: await fx.commPdf() });
  assert.equal(r.valid, true, JSON.stringify(r.validationErrors));
  assert.equal(r.rowCount, 4);
  assert.equal(r.charges.length, 4);
  assert.equal(r.awbMatch.uniqueAwbs, 2);
  assert.equal(r.duplicates.count, 0);
  assert.deepEqual(r.awbsWithMultipleCharges.map((a) => a.count), [2, 2]);
  assert.deepEqual([r.rows[0].cgst, r.rows[0].sgst, r.rows[0].total, r.rows[0].rowRounding], ["0.14", "0.14", "1.77", "-0.01"]);
  assert.equal(r.totals.csv.total, "6.49");
  assert.equal(r.totals.pdf.total, "6.50");
  assert.equal(r.reconciliation.status, "reconciled_with_rounding");
  assert.equal(r.reconciliation.totalDifference, "0.01");
  assert.equal(r.roundingDiscrepancies.filter((d) => d.scope === "row").length, 3);
  assert.equal(r.roundingDiscrepancies.find((d) => d.scope === "invoice" && d.field === "total").difference, "0.01");
  assert.equal(r.report.expenses.communicationVas, "5.50");
});

test("rounding allowance does not relax shared GST validation or hide real mismatches", async () => {
  assert.deepEqual(normalizeInvoiceRow({ invoiceReference: "X", amount: "1.50", gst: "0.27", cgst: "0.14", sgst: "0.14" }).problems, ["gst_breakdown_mismatch"]);
  const rows = fx.commRows();
  const run = async (list, pdf) => codes(await preview("communication_vas", { csv: fx.vasCsv(list), pdf }));
  assert.ok((await run([{ ...rows[0], total_amt: "1.76" }])).includes("row_total_mismatch"));
  assert.ok((await run(rows.slice(1), await fx.commPdf())).includes("invoice_taxable_mismatch"));
  assert.ok((await run(rows, await fx.commPdf({ half: "0.60", total: "6.70" }))).includes("invoice_cgst_mismatch"));
  assert.ok((await run([rows[0], rows[0]])).includes("duplicate_message_id"));
  assert.ok((await run([{ ...rows[0], charge_vas: "1.77" }])).includes("charge_vas_mismatch"));
  assert.ok((await run([{ ...rows[0], txn_date: "2026-02-31 10:00:00" }])).includes("date_invalid"));
});

test("Protect VAS is separate from communication VAS", async () => {
  const r = await preview("protect_vas", { csv: fx.vasCsv(fx.protectRows()), pdf: await fx.protectPdf() });
  assert.equal(r.valid, true, JSON.stringify(r.validationErrors));
  assert.deepEqual([r.totals.csv.taxable, r.totals.csv.gst, r.totals.csv.total, r.totals.csv.chargeVasBasis], ["5.00", "0.90", "5.90", "including_gst"]);
  assert.equal(r.report.expenses.protectVas, "5.00");
  assert.equal(r.report.expenses.communicationVas, "0.00");
  assert.ok(codes(await preview("communication_vas", { csv: fx.vasCsv(fx.protectRows()) })).includes("vas_channel_mismatch"));
  assert.ok(codes(await preview("protect_vas", { csv: fx.vasCsv(fx.commRows()) })).includes("vas_channel_mismatch"));
  assert.equal((await preview("protect_vas", { csv: fx.vasCsv(fx.protectRows()), pdf: await fx.commPdf() })).code, "PDF_WRONG_DOCUMENT");
  assert.equal((await preview("domestic_invoice", { csv: fx.vasCsv(fx.protectRows()) })).code, "CSV_HEADERS_MISSING");
});

test("credit notes keep identity, reason and classification", async () => {
  const a = await preview("credit_debit_note", { pdf: await fx.shortExcessPdf() });
  assert.equal(a.valid, true);
  assert.deepEqual(
    [a.note.memoNumber, a.note.date, a.note.amount, a.note.classification, a.note.reason, a.note.referencedDocument],
    ["SYN&E0001", "2026-01-31", "4.25", "short_excess_adjustment", "Being short & excess adjusted -DN99990001", "DN99990001"]);
  assert.equal(a.walletOverlap.status, "wallet_not_checked");
  const b = await preview("credit_debit_note", { pdf: await fx.lostPdf() });
  assert.equal(b.note.classification, "lost_shipment_commercial_credit");
  assert.equal(b.note.referencedDocument, null);
  assert.equal(b.note.sourceReference, "Claims Dashboard");
  assert.equal(b.note.amountBasis, "sub_total");
  const other = await preview("credit_debit_note", { pdf: await fx.lostPdf({ item: ["Misc"], description: "Something else" }) });
  assert.equal(other.note.classification, "unclassified_credit");
  assert.equal((await preview("credit_debit_note", { pdf: await fx.domesticPdf() })).code, "PDF_WRONG_DOCUMENT");
  // Only the refusal path is exercised; this is not a provider debit note sample.
  assert.equal((await preview("credit_debit_note", { pdf: await fx.lostPdf({ title: "Debit Note" }) })).code, "DEBIT_NOTE_FORMAT_UNVERIFIED");
  const dup = await preview("credit_debit_note", { pdf: await fx.lostPdf() }, {}, { findExisting: async () => ({ checked: true, exists: true }) });
  assert.deepEqual(codes(dup), ["duplicate_credit_note"]);
});

test("wallet claim credit is a possible match until identity is verified", async () => {
  const r = await preview("credit_debit_note", { pdf: await fx.lostPdf(), wallet: await fx.walletXlsx() }, { verifiedLinks: "x" }, context());
  assert.equal(r.walletOverlap.status, "possible_match");
  assert.equal(r.walletOverlap.finalMatch, null);
  assert.deepEqual(r.walletOverlap.candidates[0].basis, ["same_amount", "claim_note"]);
  assert.equal(r.report.credits.total, "250.00");
  assert.equal(r.report.walletMovements.credits, "250.00");

  const note = r.note;
  const row = { walletReference: "W1", transactionType: "credit", amount: "250.00", description: { notes: "Claim settled" } };
  assert.equal(matchCreditNoteToWallet(note, [row], { verifiedLinks: [{ memoNumber: note.memoNumber, walletReference: "W1" }] }).status, "possible_match");
  assert.equal(matchCreditNoteToWallet(note, [row], { verifiedLinks: [{ memoNumber: note.memoNumber, walletReference: "W1", verified: true }] }).finalMatch, "W1");
  const carried = { ...row, description: { notes: `Claim ${note.memoNumber}` } };
  assert.equal(matchCreditNoteToWallet(note, [carried]).status, "verified_match");
  assert.equal(matchCreditNoteToWallet(note, [carried, { ...carried, walletReference: "W2" }]).status, "possible_match");
  assert.equal(matchCreditNoteToWallet(note, [{ ...row, description: { notes: `${note.memoNumber}9` } }]).status, "possible_match");
  assert.equal(matchCreditNoteToWallet(note, [{ ...row, transactionType: "recharge" }]).status, "no_wallet_overlap");
});

test("ZIP extraction accepts one CSV and rejects unsafe archives", () => {
  const data = fx.codCsvText();
  assert.equal(extractSingleCsvFromZip(fx.makeZip([{ name: "a.csv", data }])).buffer.toString(), data);
  assert.equal(extractSingleCsvFromZip(fx.makeZip([{ name: "dir/" }, { name: "dir/a.csv", data, method: 0 }])).name, "a.csv");
  const rejects = (zip, code) => assert.throws(() => extractSingleCsvFromZip(zip), { code });
  for (const name of ["../a.csv", "x/../../a.csv", "/etc/a.csv", "C:/a.csv", "..\\a.csv", "a\0.csv"]) rejects(fx.makeZip([{ name, data }]), "ZIP_UNSAFE_PATH");
  rejects(fx.makeZip([{ name: "a.csv", data, attrs: (0xa1ff << 16) >>> 0 }]), "ZIP_UNSAFE_PATH");
  rejects(fx.makeZip([{ name: "a.exe", data }]), "ZIP_UNSUPPORTED_CONTENT");
  rejects(fx.makeZip([{ name: "a.csv", data }, { name: "b.csv", data }]), "ZIP_UNSUPPORTED_CONTENT");
  rejects(fx.makeZip([{ name: "a.csv", data, flags: 1 }]), "ZIP_UNSUPPORTED");
  rejects(fx.makeZip([{ name: "a.csv", data, method: 12 }]), "ZIP_UNSUPPORTED");
  rejects(fx.makeZip([{ name: "a.csv", data, declaredSize: 50 * 1024 * 1024 }]), "ZIP_TOO_LARGE");
  rejects(fx.makeZip([{ name: "a.csv", data: Buffer.alloc(3 * 1024 * 1024) }]), "ZIP_TOO_LARGE");
  rejects(fx.makeZip([{ name: "a.csv", data: Buffer.alloc(100000), declaredSize: 100 }]), "ZIP_TOO_LARGE");
  rejects(fx.makeZip([{ name: "a.csv", data, crc: 1 }]), "ZIP_INVALID");
  rejects(Buffer.from("not a zip at all, just text content"), "ZIP_INVALID");
  const good = fx.makeZip([{ name: "a.csv", data }]);
  rejects(good.subarray(0, good.length - 5), "ZIP_INVALID");
});

test("CSV and PDF readers reject malformed or unsupported input", async () => {
  assert.equal(parseFinanceCsv('\uFEFFa,b\r\n"x,1","he said ""hi"""\r\n\r\n').rows[0].values.b, 'he said "hi"');
  const rejects = (input, code, opts) => assert.throws(() => parseFinanceCsv(input, opts), { code });
  rejects('a,b\n"x,1', "CSV_MALFORMED");
  rejects('a,b\n"x"y,1', "CSV_MALFORMED");
  rejects("a,b\n1", "CSV_MALFORMED");
  rejects("a,A\n1,2", "CSV_HEADER");
  rejects("a,b\n", "CSV_NO_ROWS");
  rejects("a\n1\n2", "CSV_TOO_MANY_ROWS", { maxRows: 1 });
  rejects(Buffer.from([0x61, 0, 0x62]), "CSV_CONTENT");
  rejects(Buffer.from([0xff, 0xfe, 0x41]), "CSV_ENCODING");
  assert.equal(Object.getPrototypeOf(parseFinanceCsv("__proto__,b\n1,2").rows[0].values), null);

  assert.equal((await preview("cod_remittance", { file: fx.upload("big.csv", Buffer.alloc(FINANCE_FILE_MAX_BYTES + 1, 97)) })).code, "FILE_TOO_LARGE");
  assert.equal((await preview("cod_remittance", { file: fx.upload("a.xlsx", "x") })).code, "FILE_TYPE");
  assert.equal((await preview("cod_remittance", {})).code, "FILE_REQUIRED");
  assert.equal((await preview("nope", {})).code, "KIND_INVALID");
  await assert.rejects(extractPdfTextItems(Buffer.from("hello")), { code: "PDF_INVALID" });
  const doc = await PDFDocument.create();
  doc.addPage().drawText("x", { font: await doc.embedFont(StandardFonts.Helvetica) });
  await assert.rejects(extractPdfTextItems(Buffer.from(await doc.save())), { code: "PDF_UNSUPPORTED" });
  assert.equal((await preview("domestic_invoice", { csv: fx.domesticCsv(), pdf: await fx.domesticPdf({ extraTotals: [["Mystery fee", "1.00"]] }) })).code, "PDF_LAYOUT_UNSUPPORTED");
});

test("COD remittance associates metadata and stays pending bank reconciliation", async () => {
  const r = await preview("cod_remittance", { file: fx.codZip() }, { ...fx.COD_META, bankVerified: true }, context());
  assert.equal(r.valid, true, JSON.stringify(r.validationErrors));
  assert.equal(r.files.csv, "remittance_transactions_export_synthetic.csv");
  const row = r.rows[0];
  assert.deepEqual([row.remittanceId, row.remittanceDate, row.transactionId, row.providerStatus, row.amountPayable],
    [fx.COD_META.remittanceId, "2026-01-10", "SYNBANK000123", "Completed", "500.00"]);
  assert.equal(row.entryStatus, "bank_verification_pending");
  assert.equal(row.bankVerified, false);
  assert.deepEqual([r.settlement.providerRemittanceStatus, r.settlement.bankVerification, r.settlement.verifiedBankReceipt, r.settlement.settlementStatus, r.settlement.settled],
    ["remitted", "unverified", "0.00", "pending_reconciliation", false]);
  assert.deepEqual(r.report.codSettlements, { providerRemitted: "500.00", bankVerified: "0.00", pendingReconciliation: "500.00" });
});

test("COD remittance never invents metadata and flags mismatches", async () => {
  const bare = await preview("cod_remittance", { file: fx.codZip() });
  assert.equal(bare.valid, true);
  assert.equal(bare.metadata.missing.length, 5);
  assert.equal(bare.rows[0].remittanceId, null);
  assert.equal(bare.rows[0].transactionId, null);
  assert.equal(bare.settlement.providerRemittanceStatus, "unknown");
  const run = async (meta, rows) => codes(await preview("cod_remittance", { file: fx.codZip(rows) }, { ...fx.COD_META, ...meta }));
  assert.ok((await run({ amount: "499.00" })).includes("remittance_amount_mismatch"));
  assert.ok((await run({ remittanceId: "R99999999990002" })).includes("remittance_id_mismatch"));
  assert.ok((await run({ remittanceDate: "10/01/2026" })).includes("remittance_date_invalid"));
  assert.ok((await run({}, [fx.codRow(), fx.codRow()])).includes("duplicate_settlement"));
  assert.ok((await run({}, [fx.codRow({ "Payment Mode": "Prepaid" })])).includes("payment_mode_unsupported"));
  assert.ok((await run({}, [fx.codRow({ "Amount Payable": "600" })])).includes("payable_exceeds_cod"));
  const csv = await preview("cod_remittance", { file: fx.upload("export.csv", fx.codCsvText([fx.codRow({ "Amount Payable": "450" })])) }, { ...fx.COD_META, amount: "450" });
  assert.equal(csv.totals.csv.deduction, "50.00");
});

test("bank reconciliation separates candidate evidence from verified settlement", () => {
  const remittance = fx.COD_META;
  const credit = { bankReference: "synbank000123", amount: "500", creditDate: "2026-01-10", bankVerified: true, verified: true };
  const candidate = previewOfficialBankReconciliation({ remittance, bankCredits: [credit] });
  assert.equal(candidate.result.evidenceStatus, "candidate_match_unverified");
  assert.equal(candidate.result.settlementStatus, "pending_reconciliation");
  assert.equal(candidate.result.verifiedBankReceipt, "0.00");
  const verified = previewOfficialBankReconciliation({ remittance, bankCredits: [credit] }, { verifiedCredits: [{ bankReference: "SYNBANK000123", amount: "500.00", verified: true }] });
  assert.equal(verified.result.evidenceStatus, "verified_bank_settlement");
  assert.equal(verified.result.settled, false);
  assert.equal(verified.marksPaid, false);
  const short = previewOfficialBankReconciliation({ remittance, bankCredits: [{ ...credit, amount: "450.00" }] });
  assert.deepEqual([short.result.matchStatus, short.result.difference], ["amount_mismatch", "-50.00"]);
  const none = previewOfficialBankReconciliation({ remittance, bankCredits: [{ ...credit, bankReference: "OTHER000111" }] });
  assert.equal(none.result.matchStatus, "unmatched_bank_credit");
  assert.equal(none.unmatchedBankCredits.length, 1);
  assert.equal(previewOfficialBankReconciliation({ remittance, bankCredits: [credit, credit] }).duplicates.count, 1);
  assert.ok(codes(previewOfficialBankReconciliation({ remittance, bankCredits: [{ ...credit, creditDate: "2026-01-01" }] })).includes("bank_date_before_remittance"));
  assert.equal(previewOfficialBankReconciliation({}).valid, false);
});

test("protected orders and return 8 are review-only", async () => {
  const rows = [fx.domesticRow({ awb: DELHIVERY_PROTECTED_LIVE_AWB }), fx.domesticRow({ awb: fx.AWB(1) }), fx.domesticRow({ awb: fx.AWB(2) })];
  const r = await preview("domestic_invoice", { csv: fx.domesticCsv(rows) }, {}, {
    lookupShipments: async () => ({ available: true, shipments: { [fx.AWB(1)]: { orderId: 1, orderNumber: "106" }, [fx.AWB(2)]: { orderId: 2, orderNumber: "902", returnRequestId: 8 } } }),
  });
  assert.equal(r.valid, true);
  assert.deepEqual(r.awbMatch.protected.map((p) => p.code), ["PROTECTED_LIVE_SHIPMENT", "ORDER_106_BLOCKED", "RETURN_REQUEST_8_PROTECTED"]);
  assert.ok(r.rows.every((row) => row.reviewOnly));
});

test("category report keeps each money flow separate", () => {
  const report = buildFinanceCategoryReport({
    charges: [{ category: "freight", amount: "10" }, { category: "rto", amount: "5" }, { category: "reverse", amount: "7" }, { category: "protect_vas", amount: "2" }, { category: "communication_vas", amount: "3" }],
    credits: [{ memoNumber: "M1", classification: "short_excess_adjustment", amount: "4" }, { memoNumber: "M1", classification: "short_excess_adjustment", amount: "4" }],
    wallet: { deductions: "100", refunds: "4", recharge: "200" },
    cod: { remitted: "500", verified: "200" },
  });
  assert.deepEqual([report.expenses.freight, report.expenses.rto, report.expenses.reverse, report.expenses.vas, report.expenses.taxable], ["10.00", "5.00", "7.00", "5.00", "27.00"]);
  assert.equal(report.credits.total, "4.00");
  assert.equal(report.walletMovements.includedInExpenses, false);
  assert.equal(report.codSettlements.pendingReconciliation, "300.00");
  const dash = buildFinanceDashboard({ expenses: [{ actual: "100.00", rto: "20.00" }], wallet: [{ transactionType: "deduction", amount: "-50.00" }], env: {} });
  assert.equal(dash.categories.expenses.freight, "80.00");
  assert.equal(dash.categories.walletMovements.deductions, "50.00");
  assert.equal(dash.categories.officialStorageInstalled, false);
});

test("existing WalletReport preview is unchanged", async () => {
  const file = await fx.walletXlsx();
  const r = await previewOfficialWalletReportUpload({ ...file, size: file.buffer.length });
  assert.equal(r.ok, true);
  assert.equal(r.reconciliation.refunds, "250.00");
  assert.equal(r.isFinalCourierExpense, false);
});

test("lookups tolerate missing schema and only read", async () => {
  const seen = [];
  const query = async (sql) => { seen.push(sql); throw Object.assign(new Error("missing"), { code: "ER_NO_SUCH_TABLE" }); };
  const ctx = createOfficialFinanceContext(query);
  const r = await preview("domestic_invoice", { csv: fx.domesticCsv() }, {}, ctx);
  assert.equal(r.awbMatch.lookupAvailable, false);
  assert.equal(r.duplicates.storageChecked, false);
  await preview("credit_debit_note", { pdf: await fx.lostPdf() }, {}, ctx);
  await preview("cod_remittance", { file: fx.codZip() }, fx.COD_META, ctx);
  assert.equal((await loadOfficialFinanceTotals(query)).installed, false);
  assert.ok(seen.every((sql) => /^\s*SELECT/i.test(sql)));
});

test("official preview routes are permissioned, audited and accept multipart uploads", async () => {
  const routes = fs.readFileSync(new URL("../routes/admin.routes.js", import.meta.url), "utf8");
  assert.match(routes, /router\.post\("\/delhivery\/finance\/official\/preview", requireFinanceAccess, officialFinanceUploadMiddleware/);
  assert.match(routes, /router\.post\("\/delhivery\/finance\/official\/bank-reconciliation\/preview", requireFinanceAccess/);
  assert.match(routes, /router\.post\("\/delhivery\/finance\/official\/import", requireFinanceAccess, officialFinanceUploadMiddleware/);
  assert.match(routes, /router\.post\("\/delhivery\/finance\/official\/overlap\/resolve", requireFinanceAccess/);
  assert.match(routes, /router\.get\("\/delhivery\/finance\/official\/imports"/);
  assert.match(routes, /router\.get\("\/delhivery\/finance\/official\/discrepancies"/);
  assert.match(routes, /router\.get\("\/delhivery\/finance\/official\/ledger"/);
  assert.equal(auditModule("/delhivery/finance/official/preview"), "Reports");
  assert.equal(isCriticalAudit("POST", "/delhivery/finance/official/preview"), true);
  assert.equal(isCriticalAudit("POST", "/delhivery/finance/official/import"), true);
  assert.equal(isCriticalAudit("POST", "/delhivery/finance/official/overlap/resolve"), true);

  const handlers = createOfficialFinanceHandlers({ query: async () => [] });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = { id: 1, role: "staff", permissions: [req.get("x-perm") || "reports"] }; next(); });
  app.post("/p", requireFinanceAccess, officialFinanceUploadMiddleware, handlers.preview);
  app.post("/i", requireFinanceAccess, officialFinanceUploadMiddleware, handlers.importDocument);
  app.post("/b", requireFinanceAccess, handlers.bankReconciliation);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const form = (files) => {
    const body = new FormData();
    body.append("kind", "domestic_invoice");
    for (const [key, file] of Object.entries(files)) body.append(key, new Blob([file.buffer]), file.originalname);
    return body;
  };
  try {
    const ok = await fetch(`${base}/p`, { method: "POST", body: form({ csv: fx.domesticCsv(), pdf: await fx.domesticPdf() }) });
    assert.equal(ok.status, 200);
    const previewBody = await ok.json();
    assert.equal(previewBody.valid, true);
    assert.equal(previewBody.previewFingerprint, fingerprintOfficialPreview("domestic_invoice", previewBody.files, {}));
    const gated = new FormData();
    gated.append("kind", "domestic_invoice");
    gated.append("confirm", "true");
    gated.append("previewFingerprint", previewBody.previewFingerprint);
    gated.append("csv", new Blob([fx.domesticCsv().buffer]), "synthetic-domestic.csv");
    const blocked = await fetch(`${base}/i`, { method: "POST", body: gated });
    assert.equal(blocked.status, 409);
    assert.equal((await blocked.json()).code, "PROVIDER_FORMAT_UNVERIFIED");
    assert.equal((await fetch(`${base}/p`, { method: "POST", headers: { "x-perm": "orders" }, body: form({}) })).status, 403);
    const denied = new FormData();
    denied.append("kind", "domestic_invoice");
    denied.append("confirm", "true");
    denied.append("previewFingerprint", previewBody.previewFingerprint);
    denied.append("csv", new Blob([fx.domesticCsv().buffer]), "synthetic-domestic.csv");
    assert.equal((await fetch(`${base}/i`, { method: "POST", headers: { "x-perm": "orders" }, body: denied })).status, 403);
    const bad = await fetch(`${base}/p`, { method: "POST", body: form({ csv: fx.upload("a.exe", "x") }) });
    assert.equal(bad.status, 422);
    assert.equal((await bad.json()).code, "FILE_TYPE");
    const bank = await fetch(`${base}/b`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ remittance: fx.COD_META, bankCredits: [{ bankReference: fx.COD_META.transactionId, amount: "500.00", creditDate: "2026-01-10", bankVerified: true }] }) });
    assert.equal((await bank.json()).result.settlementStatus, "pending_reconciliation");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("per-field differences and COD discrepancies are reported without changing amounts", async () => {
  const r = await preview("communication_vas", { csv: fx.vasCsv(fx.commRows()), pdf: await fx.commPdf() });
  assert.deepEqual(r.reconciliation.differences, { taxable: "0.00", cgst: "-0.01", sgst: "-0.01", igst: "0.00", total: "0.01", gst: "-0.02" });
  assert.deepEqual([r.totals.csv.total, r.totals.pdf.total, r.report.expenses.roundingDifference], ["6.49", "6.50", "0.01"]);
  const cod = await preview("cod_remittance", { file: fx.codZip([fx.codRow({ "Amount Payable": "450.0" })]) }, { ...fx.COD_META, amount: "450.00" }, context());
  assert.equal(cod.rows[0].discrepancyCode, "partial_settlement");
  assert.equal(cod.rows[0].amountPayable, "450.00");
  assert.ok(cod.warnings.some((w) => w.code === "COD_AMOUNT_DISCREPANCY"));
});

test("escaped PDF object stream names are refused", async () => {
  await assert.rejects(extractPdfTextItems(Buffer.from("%PDF-1.5\n1 0 obj << /Type /Obj#53tm >> endobj")), { code: "PDF_UNSUPPORTED" });
});

test("stored official totals apply dashboard filters as bound parameters", async () => {
  const seen = [];
  const query = async (sql, params = []) => { seen.push({ sql, params }); return []; };
  const totals = await loadOfficialFinanceTotals(query, { awb: "A1", orderNumber: "901", settlementStatus: "unsettled", from: "2026-01-01", to: "2026-01-31" });
  assert.match(totals.scopeNote, /rounding/);
  for (const { sql, params } of seen) {
    assert.match(sql, /^\s*SELECT/);
    assert.equal((sql.match(/\?/g) || []).length, params.length);
    if (/FROM delhivery_(shipments|reverse_requests)/.test(sql)) assert.deepEqual(params, ["901"]);
    else if (/FROM delhivery_finance_notes/.test(sql)) assert.ok(params.includes("A1") && sql.includes("1 = 0"));
    else assert.ok(params.includes("A1") && params.includes("901"));
    assert.doesNotMatch(sql, /A1/);
  }
  assert.ok(seen[0].params.includes("unsettled"));
  const dash = buildFinanceDashboard({ official: totals, env: {} });
  assert.equal(dash.categories.officialScopeNote, totals.scopeNote);
  const controller = fs.readFileSync(new URL("../controllers/delhivery-admin.controller.js", import.meta.url), "utf8");
  assert.match(controller, /loadOfficialFinanceTotals\(defaultQuery, filter\)/);
  assert.match(controller, /persistOfficialFinanceDocument/);
});

test("canonical ledger counts invoice GST once and excludes wallet and COD movements", async () => {
  const invoice = await preview("domestic_invoice", { csv: fx.domesticCsv(), pdf: await fx.domesticPdf() }, {}, context());
  const rows = buildOfficialLedgerRows(invoice);
  assert.equal(rows.length, invoice.charges.length);
  assert.equal(rows.filter((row) => row.gstAmount !== "0.00").length, invoice.rows.length);
  const note = await preview("credit_debit_note", { pdf: await fx.lostPdf(), wallet: await fx.walletXlsx() }, {}, context());
  const credits = buildOfficialLedgerRows(note);
  assert.equal(credits[0].direction, "credit");
  const summary = summarizeOfficialLedger([...rows, ...credits].map((row) => ({
    direction: row.direction, total_amount: row.totalAmount, gst_amount: row.gstAmount,
  })));
  assert.equal(summary.walletDeductionsCounted, false);
  assert.equal(summary.walletRechargesCounted, false);
  assert.equal(summary.codRemittancesCounted, false);
  assert.equal(summary.walletUsedAsExpense, false);
});
