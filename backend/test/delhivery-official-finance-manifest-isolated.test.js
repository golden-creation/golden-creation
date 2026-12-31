/** Controlled official finance manifest import on disposable isolated databases only. */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { persistOfficialFinanceDocument, resolveOfficialWalletOverlap } from "../services/delhivery-finance-official-store.js";
import { persistWalletImport } from "../services/delhivery-wallet-reconciliation.js";
import { persistInvoiceImport } from "../services/delhivery-invoice-import.js";
import { persistCodSettlementImport } from "../services/delhivery-cod-settlement.js";
import { previewOfficialFinanceDocument } from "../services/delhivery-finance-official.js";
import { previewOfficialWalletReportDocument } from "../services/delhivery-finance-official-store.js";
import { loadOfficialLedger, summarizeOfficialLedger } from "../services/delhivery-finance-official-ledger.js";
import { OFFICIAL_FINANCE_DOCUMENT_MANIFEST } from "../services/delhivery-official-finance-pilot.js";
import * as fx from "./delhivery-official-finance-fixtures.js";

const sqlFile = (name) => fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
const secret = process.env.GC_MARIADB_ROOT_SECRET || "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
const engines = [
  { name: "MariaDB", port: Number(process.env.GC_MARIADB_PORT || 3312), password: process.env.GC_MARIADB_PASSWORD || (fs.existsSync(secret) ? fs.readFileSync(secret, "utf8").trim() : null) },
  { name: "MySQL", port: Number(process.env.GC_MYSQL_PORT || 3308), password: process.env.GC_MYSQL_PASSWORD || "" },
];
const sha = (file) => crypto.createHash("sha256").update(file.buffer).digest("hex");
const ORIGINAL_COD_META = {
  remittanceId: "R5193212026120100005",
  remittanceDate: "2026-12-01",
  transactionId: "AXISP00870010437",
  amount: "900.00",
  providerStatus: "Completed",
};
const originalPaths = {
  domesticCsv: "D:\\Downloads\\I103228120261216060616_1797605045.csv",
  domesticPdf: "D:\\Downloads\\INVOICE_EPL26522705.pdf",
  commCsv: "D:\\Downloads\\EPVASL26262078.csv",
  commPdf: "D:\\Downloads\\INVOICE_EPVASL26262078.pdf",
  protectCsv: "D:\\Downloads\\EPVASPL2671645.csv",
  protectPdf: "D:\\Downloads\\INVOICE_EPVASPL2671645.pdf",
  wallet: "D:\\Downloads\\WalletReport-30_12_2026-20_48_05.xlsx",
  lostPdf: "D:\\Downloads\\INVOICE_CD1737653843977.pdf",
  shortPdf: "D:\\Downloads\\INVOICE_ROUNDS&E78241.pdf",
  remittanceZip: "D:\\Downloads\\R5193212026120100005.zip",
};
const originalsPresent = () => Object.values(originalPaths).every((file) => fs.existsSync(file));
const originalFiles = () => ({
  domestic: {
    csv: { originalname: "I103228120261216060616_1797605045.csv", buffer: fs.readFileSync(originalPaths.domesticCsv) },
    pdf: { originalname: "INVOICE_EPL26522705.pdf", buffer: fs.readFileSync(originalPaths.domesticPdf) },
  },
  comm: {
    csv: { originalname: "EPVASL26262078.csv", buffer: fs.readFileSync(originalPaths.commCsv) },
    pdf: { originalname: "INVOICE_EPVASL26262078.pdf", buffer: fs.readFileSync(originalPaths.commPdf) },
  },
  protect: {
    csv: { originalname: "EPVASPL2671645.csv", buffer: fs.readFileSync(originalPaths.protectCsv) },
    pdf: { originalname: "INVOICE_EPVASPL2671645.pdf", buffer: fs.readFileSync(originalPaths.protectPdf) },
  },
  wallet: { file: { originalname: "WalletReport-30_12_2026-20_48_05.xlsx", buffer: fs.readFileSync(originalPaths.wallet) } },
  lost: {
    pdf: { originalname: "INVOICE_CD1737653843977.pdf", buffer: fs.readFileSync(originalPaths.lostPdf) },
    wallet: { originalname: "WalletReport-30_12_2026-20_48_05.xlsx", buffer: fs.readFileSync(originalPaths.wallet) },
  },
  short: {
    pdf: { originalname: "INVOICE_ROUNDS&E78241.pdf", buffer: fs.readFileSync(originalPaths.shortPdf) },
    wallet: { originalname: "WalletReport-30_12_2026-20_48_05.xlsx", buffer: fs.readFileSync(originalPaths.wallet) },
  },
  remittance: { file: { originalname: "R5193212026120100005.zip", buffer: fs.readFileSync(originalPaths.remittanceZip) } },
});

for (const engine of engines) {
  test(`official finance manifest storage on isolated ${engine.name}`, { timeout: 180000 }, async (t) => {
    if (engine.password == null || engine.port === 3306) return t.skip("isolated database is not configured");
    let conn;
    try {
      conn = await mysql.createConnection({ host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, multipleStatements: true, allowPublicKeyRetrieval: true, connectTimeout: 3000 });
    } catch {
      return t.skip(`isolated ${engine.name} is not reachable`);
    }
    const db = "gc_official_finance_manifest_itest";
    const query = async (sql, params) => (await conn.query(sql, params))[0];
    const tx = async (work) => {
      await conn.beginTransaction();
      try {
        const result = await work(query);
        await (result?.ok === false ? conn.rollback() : conn.commit());
        return result;
      } catch (error) {
        await conn.rollback();
        throw error;
      }
    };
    try {
      await query(`DROP DATABASE IF EXISTS ${db}; CREATE DATABASE ${db}; USE ${db};`);
      for (const file of ["delhivery-courier-expense-migration.sql", "delhivery-parcel-expense-migration.sql", "delhivery-accounts-migration.sql",
        "delhivery-finance-reconciliation-f78-migration.sql", "delhivery-invoice-charge-line-awb-unique-f38a-migration.sql",
        "delhivery-shipment-migration.sql", "delhivery-reverse-booking-migration.sql",
        "delhivery-finance-official-format-migration.sql", "delhivery-official-finance-persist-migration.sql"]) {
        await query(sqlFile(file));
      }
      await query(`CREATE TABLE orders (id INT PRIMARY KEY, order_number VARCHAR(40), payment_method VARCHAR(40), order_status VARCHAR(40), cod_due DECIMAL(12,2));
        CREATE TABLE return_requests (id INT PRIMARY KEY, order_id INT);`);
      await query("INSERT INTO orders VALUES (901, '901', 'Full COD', 'Delivered', 500)");
      await query("INSERT INTO orders VALUES (905, '905', 'Full COD', 'Delivered', 500)");
      await query("INSERT INTO orders VALUES (108, '108', 'Full COD', 'Dispatched', 2425)");
      await query("INSERT INTO orders VALUES (902, '902', 'Full COD', 'Delivered', 900)");
      await query("INSERT INTO return_requests VALUES (8, 901)");
      await query(`INSERT INTO delhivery_shipments (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount,
        pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status) VALUES (905, '905', 'B5', ?, 'P1', 'surface', 'cod', 500, 'L', 100, 1, 1, 1, 'booked')`,
      [fx.AWB(5)]);
      await query(`INSERT INTO delhivery_shipments (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount,
        pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status) VALUES (108, '108', 'B108', '48351010003194', 'P108', 'surface', 'cod', 2425, 'L', 100, 1, 1, 1, 'booked')`);
      await query(`INSERT INTO delhivery_shipments (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount,
        pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status) VALUES (902, '902', 'B902', '48351010003076', 'P902', 'surface', 'cod', 900, 'L', 100, 1, 1, 1, 'booked')`);

      const originalDeps = {
        isolatedFake: true,
        officialFinancePilotOverride: true,
        adminId: 7,
        adminRole: "Super Admin",
        requirePreviewFingerprint: true,
        runInTransaction: tx,
      };
      if (originalsPresent()) {
        const original = originalFiles();
        const domesticPreview = await previewOfficialFinanceDocument("domestic_invoice", original.domestic, {}, { lookupShipments: async () => ({ available: true, shipments: {} }) });
        assert.equal(domesticPreview.valid, true, JSON.stringify(domesticPreview.validationErrors));
        const storedDomestic = await persistOfficialFinanceDocument("domestic_invoice", original.domestic, {}, { ...originalDeps, previewFingerprint: domesticPreview.previewFingerprint });
        assert.equal(storedDomestic.ok, true, JSON.stringify(storedDomestic));
        assert.equal(storedDomestic.importBatchId, 1);
        const [batch1] = await query("SELECT invoice_reference, total_amount, import_batch_id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'");
        assert.deepEqual([batch1.invoice_reference, batch1.total_amount, Number(batch1.import_batch_id)], ["EPL26522705", "521.56", 1]);
        assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original.domestic, {}, { ...originalDeps, previewFingerprint: domesticPreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");
        assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'")).length, 1);
      }

      const comm = { csv: fx.vasCsv(fx.commRows()), pdf: await fx.commPdf() };
      const protect = { csv: fx.vasCsv(fx.protectRows()), pdf: await fx.protectPdf() };
      const wallet = await fx.walletXlsx();
      const creditPdf = await fx.lostPdf();
      const remittance = { file: fx.codZip() };
      const commPreview = await previewOfficialFinanceDocument("communication_vas", comm, {}, { lookupShipments: async () => ({ available: true, shipments: {} }) });
      const protectPreview = await previewOfficialFinanceDocument("protect_vas", protect, {}, { lookupShipments: async () => ({ available: true, shipments: {} }) });
      const creditPreview = await previewOfficialFinanceDocument("credit_debit_note", { pdf: creditPdf, wallet }, {}, { lookupShipments: async () => ({ available: true, shipments: {} }) });
      const remittancePreview = await previewOfficialFinanceDocument("cod_remittance", remittance, fx.COD_META, { lookupShipments: async () => ({ available: true, shipments: {} }) });
      const walletPreview = await previewOfficialWalletReportDocument({ file: wallet }, {});
      assert.equal(commPreview.valid, true, JSON.stringify(commPreview.validationErrors));
      assert.equal(protectPreview.valid, true, JSON.stringify(protectPreview.validationErrors));
      assert.equal(creditPreview.valid, true, JSON.stringify(creditPreview.validationErrors));
      assert.equal(remittancePreview.valid, true, JSON.stringify(remittancePreview.validationErrors));
      assert.equal(walletPreview.ok, true, JSON.stringify(walletPreview.validationErrors));

      const manifest = [
        { kind: "communication_vas", identity: "EPVASLTEST01", csvSha256: sha(comm.csv), pdfSha256: sha(comm.pdf), sourceRowCount: commPreview.rowCount, taxableAmount: commPreview.totals.csv.taxable, totalAmount: commPreview.totals.pdf.total },
        { kind: "protect_vas", identity: "EPVASPLTEST01", csvSha256: sha(protect.csv), pdfSha256: sha(protect.pdf), sourceRowCount: protectPreview.rowCount, taxableAmount: protectPreview.totals.csv.taxable, totalAmount: protectPreview.totals.pdf.total },
        { kind: "wallet_report", identity: "WalletReport-31_01_2026-10_00_00", fileSha256: sha(wallet), uniqueTransactions: walletPreview.uniqueTransactions },
        { kind: "credit_debit_note", identity: "CDSYN0001", pdfSha256: sha(creditPdf), classification: creditPreview.note.classification, amount: creditPreview.note.amount },
        { kind: "cod_remittance", identity: fx.COD_META.remittanceId, fileSha256: sha(remittance.file), csvSha256: remittancePreview.files.csvSha256, amount: remittancePreview.totals.csv.amountPayable, sourceRowCount: remittancePreview.rowCount },
      ];
      const deps = {
        isolatedFake: true,
        officialFinancePilotOverride: true,
        officialFinancePilotManifestOverride: manifest,
        adminId: 7,
        adminRole: "Super Admin",
        requirePreviewFingerprint: true,
        runInTransaction: tx,
      };

      assert.equal((await persistOfficialFinanceDocument("communication_vas", comm, {}, { runInTransaction: tx })).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistOfficialFinanceDocument("debit_note", { pdf: creditPdf }, {}, deps)).code, "PILOT_KIND_NOT_AUTHORIZED");
      const debitPdf = await fx.lostPdf({ title: "Debit Note" });
      const debitPreview = await previewOfficialFinanceDocument("credit_debit_note", { pdf: debitPdf }, {}, { lookupShipments: async () => ({ available: true, shipments: {} }) }).then((result) => result, (error) => error);
      assert.equal(debitPreview.code, "DEBIT_NOTE_FORMAT_UNVERIFIED");
      const debitPersist = await persistOfficialFinanceDocument("credit_debit_note", { pdf: debitPdf, wallet }, {}, deps).then((result) => result, (error) => error);
      assert.ok(
        ["DEBIT_NOTE_FORMAT_UNVERIFIED", "DOCUMENT_INVALID", "PDF_WRONG_DOCUMENT", "PILOT_HASH_MISMATCH", "PILOT_KIND_NOT_AUTHORIZED"].includes(debitPersist.code),
        JSON.stringify(debitPersist)
      );
      assert.equal((await persistWalletImport(query, [], deps)).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistInvoiceImport(query, [], deps)).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistCodSettlementImport(query, [], deps)).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await resolveOfficialWalletOverlap({ memoNumber: "CDSYN0001", walletReference: "SYN-TXN-1", evidenceBasis: "operator_evidence", evidenceNote: "enough evidence" }, deps)).code, "PROVIDER_FORMAT_UNVERIFIED");

      const storedComm = await persistOfficialFinanceDocument("communication_vas", comm, {}, { ...deps, previewFingerprint: commPreview.previewFingerprint });
      assert.equal(storedComm.ok, true, JSON.stringify(storedComm));
      const storedProtect = await persistOfficialFinanceDocument("protect_vas", protect, {}, { ...deps, previewFingerprint: protectPreview.previewFingerprint });
      assert.equal(storedProtect.ok, true, JSON.stringify(storedProtect));
      const storedWallet = await persistOfficialFinanceDocument("wallet_report", { file: wallet }, {}, { ...deps, previewFingerprint: walletPreview.previewFingerprint });
      assert.equal(storedWallet.ok, true, JSON.stringify(storedWallet));
      assert.equal(storedWallet.isFinalCourierExpense, false);
      assert.equal((await query("SELECT id FROM delhivery_official_expense_ledger WHERE source_kind = 'wallet_report'")).length, 0);
      const storedCredit = await persistOfficialFinanceDocument("credit_debit_note", { pdf: creditPdf, wallet }, {}, { ...deps, previewFingerprint: creditPreview.previewFingerprint });
      assert.equal(storedCredit.ok, true, JSON.stringify(storedCredit));
      const [note] = await query("SELECT wallet_match_status, wallet_match_verified FROM delhivery_finance_notes WHERE memo_number = 'CDSYN0001'");
      assert.deepEqual([note.wallet_match_status, Number(note.wallet_match_verified)], ["possible_match", 0]);
      const storedRemittance = await persistOfficialFinanceDocument("cod_remittance", remittance, fx.COD_META, { ...deps, previewFingerprint: remittancePreview.previewFingerprint });
      assert.equal(storedRemittance.ok, true, JSON.stringify(storedRemittance));
      assert.equal(storedRemittance.marksPaid, false);
      const [entry] = await query("SELECT bank_verified, entry_status FROM delhivery_settlement_entries WHERE awb_number = ?", [fx.AWB(5)]);
      assert.deepEqual([Number(entry.bank_verified), entry.entry_status], [0, "bank_verification_pending"]);
      const receivables = await query("SELECT settled_amount FROM delhivery_cod_receivables");
      if (receivables.length) assert.equal(receivables[0].settled_amount, "0.00");

      assert.equal((await persistOfficialFinanceDocument("communication_vas", comm, {}, { ...deps, previewFingerprint: commPreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");
      assert.equal((await persistOfficialFinanceDocument("wallet_report", { file: wallet }, {}, { ...deps, previewFingerprint: walletPreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");
      assert.equal((await persistOfficialFinanceDocument("credit_debit_note", { pdf: creditPdf, wallet }, {}, { ...deps, previewFingerprint: creditPreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");
      assert.equal((await persistOfficialFinanceDocument("cod_remittance", remittance, fx.COD_META, { ...deps, previewFingerprint: remittancePreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");
      assert.equal((await query("SELECT id FROM delhivery_courier_expenses")).length, 0);
      assert.equal((await query("SELECT id FROM delhivery_wallet_transactions")).length, walletPreview.uniqueTransactions);

      if (originalsPresent()) {
        const original = originalFiles();
        const lookup = { lookupShipments: async () => ({ available: true, shipments: {} }) };
        assert.equal(OFFICIAL_FINANCE_DOCUMENT_MANIFEST.length, 7);
        const domesticPreview = await previewOfficialFinanceDocument("domestic_invoice", original.domestic, {}, lookup);
        assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original.domestic, {}, { ...originalDeps, previewFingerprint: domesticPreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");
        assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'")).length, 1);
        const [preserved] = await query("SELECT total_amount, import_batch_id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'");
        assert.deepEqual([preserved.total_amount, Number(preserved.import_batch_id)], ["521.56", 1]);

        const commPreviewOriginal = await previewOfficialFinanceDocument("communication_vas", original.comm, {}, lookup);
        assert.equal(commPreviewOriginal.valid, true, JSON.stringify(commPreviewOriginal.validationErrors));
        assert.deepEqual(
          [commPreviewOriginal.document.reference, commPreviewOriginal.rowCount, commPreviewOriginal.totals.csv.taxable, commPreviewOriginal.totals.csv.total, commPreviewOriginal.totals.pdf.gst, commPreviewOriginal.totals.pdf.total, commPreviewOriginal.reconciliation.totalDifference],
          ["EPVASL26262078", 11, "12.50", "14.75", "2.26", "14.76", "0.01"]
        );
        const storedCommOriginal = await persistOfficialFinanceDocument("communication_vas", original.comm, {}, { ...originalDeps, previewFingerprint: commPreviewOriginal.previewFingerprint });
        assert.equal(storedCommOriginal.ok, true, JSON.stringify(storedCommOriginal));
        const [vasInvoice] = await query("SELECT rounding_difference, gst_amount, total_amount, source_cgst_amount, source_sgst_amount, source_igst_amount, source_total_amount FROM delhivery_courier_invoices WHERE invoice_reference = 'EPVASL26262078'");
        const sourceGst = (Number(vasInvoice.source_cgst_amount) + Number(vasInvoice.source_sgst_amount) + Number(vasInvoice.source_igst_amount)).toFixed(2);
        assert.deepEqual(
          [vasInvoice.rounding_difference, vasInvoice.gst_amount, vasInvoice.total_amount, sourceGst, vasInvoice.source_total_amount],
          ["0.01", "2.26", "14.76", "2.28", "14.75"]
        );
        const vasLedger = await loadOfficialLedger(query, { sourceKind: "communication_vas" });
        const vasSummary = summarizeOfficialLedger(vasLedger.rows.filter((row) => row.source_reference === "EPVASL26262078"));
        assert.equal(vasLedger.rows.filter((row) => row.source_reference === "EPVASL26262078").length, 11);
        assert.equal(vasSummary.gstTotal, "2.28");
        assert.equal(vasSummary.expenseTotal, "14.78");
        assert.equal((await query("SELECT id FROM delhivery_invoice_rounding_differences WHERE invoice_id = (SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPVASL26262078')")).length > 0, true);
        assert.equal((await persistOfficialFinanceDocument("communication_vas", original.comm, {}, { ...originalDeps, previewFingerprint: commPreviewOriginal.previewFingerprint })).code, "DUPLICATE_DOCUMENT");

        const lostNoWallet = await previewOfficialFinanceDocument("credit_debit_note", { pdf: original.lost.pdf }, {}, lookup);
        assert.equal(lostNoWallet.walletOverlap.status, "wallet_not_checked");
        const lostUnmatchedWallet = await previewOfficialFinanceDocument("credit_debit_note", { pdf: original.lost.pdf, wallet }, {}, lookup);
        assert.equal(lostUnmatchedWallet.walletOverlap.status, "no_wallet_overlap");
        assert.equal(lostUnmatchedWallet.walletOverlap.finalMatch, null);
        assert.equal((await query("SELECT id FROM delhivery_finance_notes WHERE memo_number = 'CD1737653843977'")).length, 0);

        const protectPreviewOriginal = await previewOfficialFinanceDocument("protect_vas", original.protect, {}, lookup);
        assert.equal(protectPreviewOriginal.valid, true, JSON.stringify(protectPreviewOriginal.validationErrors));
        assert.deepEqual(
          [protectPreviewOriginal.document.reference, protectPreviewOriginal.rowCount, protectPreviewOriginal.totals.csv.taxable, protectPreviewOriginal.totals.pdf.total, protectPreviewOriginal.reconciliation.totalDifference],
          ["EPVASPL2671645", 7, "11.33", "13.37", "0.00"]
        );
        assert.equal((await persistOfficialFinanceDocument("protect_vas", original.protect, {}, { ...originalDeps, previewFingerprint: protectPreviewOriginal.previewFingerprint })).ok, true);

        const walletPreviewOriginal = await previewOfficialWalletReportDocument(original.wallet, {});
        assert.equal(walletPreviewOriginal.ok, true, JSON.stringify(walletPreviewOriginal.validationErrors));
        assert.equal(walletPreviewOriginal.uniqueTransactions, 38);
        const expensesBeforeWallet = summarizeOfficialLedger((await loadOfficialLedger(query)).rows).expenseTotal;
        const storedWalletOriginal = await persistOfficialFinanceDocument("wallet_report", original.wallet, {}, { ...originalDeps, previewFingerprint: walletPreviewOriginal.previewFingerprint });
        assert.equal(storedWalletOriginal.ok, true, JSON.stringify(storedWalletOriginal));
        assert.equal(storedWalletOriginal.isFinalCourierExpense, false);
        const [protectedRow] = await query("SELECT order_id, verified, awb_number FROM delhivery_wallet_transactions WHERE awb_number = '48351010003194'");
        assert.ok(protectedRow);
        assert.deepEqual([protectedRow.order_id, Number(protectedRow.verified)], [null, 0]);
        assert.equal((await query("SELECT id FROM delhivery_official_expense_ledger WHERE source_kind = 'wallet_report'")).length, 0);
        assert.equal(summarizeOfficialLedger((await loadOfficialLedger(query)).rows).expenseTotal, expensesBeforeWallet);
        assert.equal((await query("SELECT id FROM delhivery_courier_expenses")).length, 0);
        const [order108] = await query("SELECT order_status, payment_method, cod_due FROM orders WHERE id = 108");
        assert.deepEqual([order108.order_status, order108.payment_method, String(order108.cod_due)], ["Dispatched", "Full COD", "2425.00"]);
        assert.equal((await query("SELECT id FROM delhivery_cod_receivables WHERE order_id = 108")).length, 0);

        const lostStoredWalletPreview = await previewOfficialFinanceDocument("credit_debit_note", { pdf: original.lost.pdf }, {}, {
          lookupShipments: async () => ({ available: true, shipments: {} }),
          loadWalletCredits: async () => query("SELECT wallet_reference AS walletReference, transaction_type AS transactionType, amount, awb_number AS awbNumber, provider_reference AS providerReference, transaction_date AS transactionDate FROM delhivery_wallet_transactions WHERE transaction_type = 'credit'"),
        });
        assert.equal(lostStoredWalletPreview.walletOverlap.status, "possible_match");
        assert.equal(lostStoredWalletPreview.walletOverlap.finalMatch, null);
        const lostPreviewOriginal = await previewOfficialFinanceDocument("credit_debit_note", original.lost, {}, lookup);
        assert.equal(lostPreviewOriginal.valid, true, JSON.stringify(lostPreviewOriginal.validationErrors));
        assert.deepEqual([lostPreviewOriginal.note.memoNumber, lostPreviewOriginal.note.classification, lostPreviewOriginal.note.amount, lostPreviewOriginal.walletOverlap.status], ["CD1737653843977", "lost_shipment_commercial_credit", "199.00", "possible_match"]);
        assert.equal((await persistOfficialFinanceDocument("credit_debit_note", original.lost, {}, { ...originalDeps, previewFingerprint: lostPreviewOriginal.previewFingerprint })).ok, true);
        const [lostNote] = await query("SELECT wallet_match_status, wallet_match_verified FROM delhivery_finance_notes WHERE memo_number = 'CD1737653843977'");
        assert.deepEqual([lostNote.wallet_match_status, Number(lostNote.wallet_match_verified)], ["possible_match", 0]);
        assert.equal((await resolveOfficialWalletOverlap({ memoNumber: "CD1737653843977", walletReference: "SYN-TXN-1", evidenceBasis: "operator_evidence", evidenceNote: "enough evidence" }, originalDeps)).code, "PROVIDER_FORMAT_UNVERIFIED");

        const shortPreviewOriginal = await previewOfficialFinanceDocument("credit_debit_note", original.short, {}, lookup);
        assert.equal(shortPreviewOriginal.valid, true, JSON.stringify(shortPreviewOriginal.validationErrors));
        assert.deepEqual([shortPreviewOriginal.note.memoNumber, shortPreviewOriginal.note.classification, shortPreviewOriginal.note.amount], ["ROUNDS&E78241", "short_excess_adjustment", "3.54"]);
        assert.equal((await persistOfficialFinanceDocument("credit_debit_note", original.short, {}, { ...originalDeps, previewFingerprint: shortPreviewOriginal.previewFingerprint })).ok, true);
        const [shortNote] = await query("SELECT wallet_match_verified FROM delhivery_finance_notes WHERE memo_number = 'ROUNDS&E78241'");
        assert.equal(Number(shortNote.wallet_match_verified), 0);

        const remittanceBare = await previewOfficialFinanceDocument("cod_remittance", original.remittance, {}, lookup);
        assert.equal(remittanceBare.valid, true, JSON.stringify(remittanceBare.validationErrors));
        assert.equal((await persistOfficialFinanceDocument("cod_remittance", original.remittance, {}, { ...originalDeps, previewFingerprint: remittanceBare.previewFingerprint })).code, "PILOT_INVOICE_NOT_AUTHORIZED");
        const remittancePreviewOriginal = await previewOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, lookup);
        assert.equal(remittancePreviewOriginal.valid, true, JSON.stringify(remittancePreviewOriginal.validationErrors));
        assert.deepEqual(
          [remittancePreviewOriginal.document.reference, remittancePreviewOriginal.totals.csv.amountPayable, remittancePreviewOriginal.settlement.settlementStatus, remittancePreviewOriginal.files.fileSha256, remittancePreviewOriginal.files.csvSha256],
          ["R5193212026120100005", "900.00", "pending_reconciliation", "909d17aab4861f38b71077d635d2da281e2061a1407a2e2e43f2a495009a2147", "c3aa559264f42756b4afc99683214e3765e2229b44fe93fc539e39d66f3cb6e1"]
        );
        const storedRemittanceOriginal = await persistOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, { ...originalDeps, previewFingerprint: remittancePreviewOriginal.previewFingerprint });
        assert.equal(storedRemittanceOriginal.ok, true, JSON.stringify(storedRemittanceOriginal));
        assert.equal(storedRemittanceOriginal.marksPaid, false);
        const [originalEntry] = await query("SELECT bank_verified, entry_status, remittance_amount, utr_reference FROM delhivery_settlement_entries WHERE awb_number = '48351010003076'");
        assert.deepEqual([Number(originalEntry.bank_verified), originalEntry.entry_status, originalEntry.remittance_amount, originalEntry.utr_reference], [0, "bank_verification_pending", "900.00", "AXISP00870010437"]);
        const [originalReceivable] = await query("SELECT settled_amount FROM delhivery_cod_receivables WHERE order_id = 902");
        assert.equal(originalReceivable.settled_amount, "0.00");
        assert.equal((await persistOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, { ...originalDeps, previewFingerprint: remittancePreviewOriginal.previewFingerprint })).code, "DUPLICATE_DOCUMENT");

        const previous = {
          runtime: process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED,
          closed: process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED,
          admins: process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS,
          financeClosed: process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED,
        };
        try {
          process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED = "true";
          delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED;
          delete process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED;
          delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS;
          const liveDeps = { adminId: 1, adminRole: "Super Admin", previewFingerprint: remittancePreviewOriginal.previewFingerprint, requirePreviewFingerprint: true, runInTransaction: tx };
          assert.equal((await persistOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, liveDeps)).code, "PILOT_ADMIN_ALLOWLIST_REQUIRED");
          process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS = "1";
          assert.equal((await persistOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, { ...liveDeps, adminRole: "staff" })).code, "PILOT_ADMIN_NOT_AUTHORIZED");
          process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED = "true";
          assert.equal((await persistOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, liveDeps)).code, "PILOT_GATE_CLOSED");
          delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED;
          process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED = "true";
          assert.equal((await persistOfficialFinanceDocument("cod_remittance", original.remittance, ORIGINAL_COD_META, liveDeps)).code, "PILOT_GATE_CLOSED");
        } finally {
          if (previous.runtime == null) delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED;
          else process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED = previous.runtime;
          if (previous.closed == null) delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED;
          else process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED = previous.closed;
          if (previous.admins == null) delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS;
          else process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS = previous.admins;
          if (previous.financeClosed == null) delete process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED;
          else process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED = previous.financeClosed;
        }
      }
    } finally {
      await query(`DROP DATABASE IF EXISTS ${db}`).catch(() => {});
      await conn.end();
    }
  });

  test(`official finance remaining documents persist independently of import order on isolated ${engine.name}`, { timeout: 180000 }, async (t) => {
    if (engine.password == null || engine.port === 3306) return t.skip("isolated database is not configured");
    if (!originalsPresent()) return t.skip("original finance documents are not present locally");
    let conn;
    try {
      conn = await mysql.createConnection({ host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, multipleStatements: true, allowPublicKeyRetrieval: true, connectTimeout: 3000 });
    } catch {
      return t.skip(`isolated ${engine.name} is not reachable`);
    }
    const db = "gc_official_finance_manifest_order_itest";
    const query = async (sql, params) => (await conn.query(sql, params))[0];
    const tx = async (work) => {
      await conn.beginTransaction();
      try {
        const result = await work(query);
        await (result?.ok === false ? conn.rollback() : conn.commit());
        return result;
      } catch (error) {
        await conn.rollback();
        throw error;
      }
    };
    try {
      await query(`DROP DATABASE IF EXISTS ${db}; CREATE DATABASE ${db}; USE ${db};`);
      for (const file of ["delhivery-courier-expense-migration.sql", "delhivery-parcel-expense-migration.sql", "delhivery-accounts-migration.sql",
        "delhivery-finance-reconciliation-f78-migration.sql", "delhivery-invoice-charge-line-awb-unique-f38a-migration.sql",
        "delhivery-shipment-migration.sql", "delhivery-reverse-booking-migration.sql",
        "delhivery-finance-official-format-migration.sql", "delhivery-official-finance-persist-migration.sql"]) {
        await query(sqlFile(file));
      }
      await query(`CREATE TABLE orders (id INT PRIMARY KEY, order_number VARCHAR(40), payment_method VARCHAR(40), order_status VARCHAR(40), cod_due DECIMAL(12,2));
        CREATE TABLE return_requests (id INT PRIMARY KEY, order_id INT);`);
      await query("INSERT INTO orders VALUES (108, '108', 'Full COD', 'Dispatched', 2425)");
      await query("INSERT INTO orders VALUES (902, '902', 'Full COD', 'Delivered', 900)");
      await query("INSERT INTO return_requests VALUES (8, 108)");
      await query(`INSERT INTO delhivery_shipments (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount,
        pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status) VALUES (108, '108', 'B108', '48351010003194', 'P108', 'surface', 'cod', 2425, 'L', 100, 1, 1, 1, 'booked')`);
      await query(`INSERT INTO delhivery_shipments (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount,
        pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status) VALUES (902, '902', 'B902', '48351010003076', 'P902', 'surface', 'cod', 900, 'L', 100, 1, 1, 1, 'booked')`);

      const original = originalFiles();
      const lookup = { lookupShipments: async () => ({ available: true, shipments: {} }) };
      const deps = {
        isolatedFake: true,
        officialFinancePilotOverride: true,
        adminId: 7,
        adminRole: "Super Admin",
        requirePreviewFingerprint: true,
        runInTransaction: tx,
      };
      const persistPreview = async (kind, files, metadata = {}) => {
        const preview = kind === "wallet_report"
          ? await previewOfficialWalletReportDocument(files, {})
          : await previewOfficialFinanceDocument(kind, files, metadata, lookup);
        const stored = await persistOfficialFinanceDocument(kind, files, metadata, { ...deps, previewFingerprint: preview.previewFingerprint });
        assert.equal(stored.ok, true, JSON.stringify(stored));
        return preview;
      };

      await persistPreview("cod_remittance", original.remittance, ORIGINAL_COD_META);
      await persistPreview("credit_debit_note", original.lost);
      await persistPreview("credit_debit_note", original.short);
      await persistPreview("wallet_report", original.wallet);
      await persistPreview("protect_vas", original.protect);
      await persistPreview("communication_vas", original.comm);
      const domesticPreview = await persistPreview("domestic_invoice", original.domestic);
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original.domestic, {}, { ...deps, previewFingerprint: domesticPreview.previewFingerprint })).code, "DUPLICATE_DOCUMENT");

      const [lostNote] = await query("SELECT wallet_match_status, wallet_match_verified FROM delhivery_finance_notes WHERE memo_number = 'CD1737653843977'");
      assert.deepEqual([lostNote.wallet_match_status, Number(lostNote.wallet_match_verified)], ["possible_match", 0]);
      const [vasInvoice] = await query("SELECT rounding_difference, total_amount, source_total_amount FROM delhivery_courier_invoices WHERE invoice_reference = 'EPVASL26262078'");
      assert.deepEqual([vasInvoice.rounding_difference, vasInvoice.total_amount, vasInvoice.source_total_amount], ["0.01", "14.76", "14.75"]);
      const ledger = summarizeOfficialLedger((await loadOfficialLedger(query)).rows);
      assert.equal(ledger.walletUsedAsExpense, false);
      assert.equal((await query("SELECT id FROM delhivery_official_expense_ledger WHERE source_kind = 'wallet_report'")).length, 0);
      const [protectedRow] = await query("SELECT order_id, verified FROM delhivery_wallet_transactions WHERE awb_number = '48351010003194'");
      assert.deepEqual([protectedRow.order_id, Number(protectedRow.verified)], [null, 0]);
      const [order108] = await query("SELECT order_status, cod_due FROM orders WHERE id = 108");
      assert.deepEqual([order108.order_status, String(order108.cod_due)], ["Dispatched", "2425.00"]);
      const [entry] = await query("SELECT bank_verified, entry_status FROM delhivery_settlement_entries WHERE awb_number = '48351010003076'");
      assert.deepEqual([Number(entry.bank_verified), entry.entry_status], [0, "bank_verification_pending"]);
      const [receivable] = await query("SELECT settled_amount FROM delhivery_cod_receivables WHERE order_id = 902");
      assert.equal(receivable.settled_amount, "0.00");
      assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'")).length, 1);
    } finally {
      await query(`DROP DATABASE IF EXISTS ${db}`).catch(() => {});
      await conn.end();
    }
  });
}
