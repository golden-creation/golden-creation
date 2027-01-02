/** Official finance first-import pilot on disposable isolated databases only. */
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
import * as fx from "./delhivery-official-finance-fixtures.js";

const sqlFile = (name) => fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
const secret = process.env.GC_MARIADB_ROOT_SECRET || "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
const engines = [
  { name: "MariaDB", port: Number(process.env.GC_MARIADB_PORT || 3312), password: process.env.GC_MARIADB_PASSWORD || (fs.existsSync(secret) ? fs.readFileSync(secret, "utf8").trim() : null) },
  { name: "MySQL", port: Number(process.env.GC_MYSQL_PORT || 3308), password: process.env.GC_MYSQL_PASSWORD || "" },
];
const sha = (file) => crypto.createHash("sha256").update(file.buffer).digest("hex");
const originalCsvPath = "D:\\Downloads\\I103228120261216060616_1797605045.csv";
const originalPdfPath = "D:\\Downloads\\INVOICE_EPL26522705.pdf";

const fiveRows = () => [1, 2, 3, 4, 5].map((n) => fx.domesticRow({
  awb: fx.AWB(n), dl: 2000, ref: "EPLPILOT0001", order: `SYN-${n}`,
}));

for (const engine of engines) {
  test(`official finance pilot storage on isolated ${engine.name}`, { timeout: 90000 }, async (t) => {
    if (engine.password == null || engine.port === 3306) return t.skip("isolated database is not configured");
    let conn;
    try {
      conn = await mysql.createConnection({ host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, multipleStatements: true, allowPublicKeyRetrieval: true, connectTimeout: 3000 });
    } catch {
      return t.skip(`isolated ${engine.name} is not reachable`);
    }
    const db = "gc_official_finance_pilot_itest";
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
      await query("INSERT INTO return_requests VALUES (8, 901)");

      const csv = fx.domesticCsv(fiveRows());
      const pdf = await fx.domesticPdf({ number: "EPLPILOT0001", sub: "100.00", half: "9.00", total: "118.00" });
      const files = { csv, pdf };
      const preview = await previewOfficialFinanceDocument("domestic_invoice", files, {}, {
        lookupShipments: async () => ({ available: true, shipments: {} }),
      });
      assert.equal(preview.valid, true, JSON.stringify(preview.validationErrors));
      assert.equal(preview.rowCount, 5);
      const override = {
        invoiceReference: "EPLPILOT0001",
        taxableAmount: "100.00",
        gstAmount: "18.00",
        totalAmount: "118.00",
        sourceRowCount: 5,
        reconciliationDifference: "0.00",
        csvSha256: sha(csv),
        pdfSha256: sha(pdf),
      };
      const pilotDeps = {
        isolatedFake: true,
        officialFinancePilotOverride: true,
        officialFinancePilotDocumentOverride: override,
        adminId: 7,
        adminRole: "Super Admin",
        previewFingerprint: preview.previewFingerprint,
        requirePreviewFingerprint: true,
        runInTransaction: tx,
      };

      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, { runInTransaction: tx })).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistOfficialFinanceDocument("communication_vas", { csv: fx.vasCsv(fx.commRows()), pdf: await fx.commPdf() }, {}, pilotDeps)).code, "PILOT_HASH_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("protect_vas", { csv: fx.vasCsv(fx.protectRows()), pdf: await fx.protectPdf() }, {}, pilotDeps)).code, "PILOT_HASH_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("credit_debit_note", { pdf: await fx.lostPdf(), wallet: await fx.walletXlsx() }, {}, pilotDeps)).code, "PILOT_HASH_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("cod_remittance", { file: fx.codZip() }, fx.COD_META, pilotDeps)).code, "PILOT_HASH_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("wallet_report", { file: await fx.walletXlsx() }, {}, pilotDeps)).code, "PILOT_HASH_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", { csv: fx.domesticCsv(), pdf: await fx.domesticPdf() }, {}, pilotDeps)).code, "PILOT_HASH_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, { ...pilotDeps, officialFinancePilotOverride: false })).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, { ...pilotDeps, officialFinancePilotGateClosed: true })).code, "PILOT_GATE_CLOSED");
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, { ...pilotDeps, adminId: 0 })).code, "PILOT_ADMIN_NOT_AUTHORIZED");
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, { ...pilotDeps, previewFingerprint: "deadbeef" })).code, "PREVIEW_MISMATCH");
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, { ...pilotDeps, automatic: true })).code, "AUTOMATIC_FINANCE_IMPORT_DISABLED");
      assert.equal((await resolveOfficialWalletOverlap({ memoNumber: "X", walletReference: "Y", evidenceBasis: "operator_evidence", evidenceNote: "enough evidence" }, pilotDeps)).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistWalletImport(query, [], pilotDeps)).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistInvoiceImport(query, [], pilotDeps)).code, "PROVIDER_FORMAT_UNVERIFIED");
      assert.equal((await persistCodSettlementImport(query, [], pilotDeps)).code, "PROVIDER_FORMAT_UNVERIFIED");

      const stored = await persistOfficialFinanceDocument("domestic_invoice", files, {}, pilotDeps);
      assert.equal(stored.ok, true, JSON.stringify(stored));
      assert.equal(stored.officialFinancePilot, true);
      assert.equal(stored.posted, false);
      assert.equal(stored.changesAccounts, false);
      assert.deepEqual(stored.unmatchedAwbs, [fx.AWB(1), fx.AWB(2), fx.AWB(3), fx.AWB(4), fx.AWB(5)]);
      const [line] = await query("SELECT order_id FROM delhivery_invoice_charge_lines WHERE awb_number = ?", [fx.AWB(1)]);
      assert.equal(line.order_id, null);
      assert.equal((await query("SELECT id FROM delhivery_invoice_source_rows")).length, 5);
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", files, {}, pilotDeps)).code, "DUPLICATE_DOCUMENT");
      assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPLPILOT0001'")).length, 1);
      assert.equal((await query("SELECT id FROM delhivery_finance_events WHERE event_type = 'official_invoice_import'")).length, 1);

      if (fs.existsSync(originalCsvPath) && fs.existsSync(originalPdfPath)) {
        const original = {
          csv: { originalname: "I103228120261216060616_1797605045.csv", buffer: fs.readFileSync(originalCsvPath) },
          pdf: { originalname: "INVOICE_EPL26522705.pdf", buffer: fs.readFileSync(originalPdfPath) },
        };
        const originalPreview = await previewOfficialFinanceDocument("domestic_invoice", original, {}, {
          lookupShipments: async () => ({ available: true, shipments: {} }),
        });
        assert.equal(originalPreview.valid, true, JSON.stringify(originalPreview.validationErrors));
        assert.equal(originalPreview.document.reference, "EPL26522705");
        assert.deepEqual([originalPreview.rowCount, originalPreview.totals.csv.taxable, originalPreview.totals.csv.gst, originalPreview.totals.csv.total, originalPreview.reconciliation.totalDifference],
          [5, "442.00", "79.56", "521.56", "0.00"]);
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
          const originalDeps = {
            adminId: 1,
            adminRole: "Super Admin",
            previewFingerprint: originalPreview.previewFingerprint,
            requirePreviewFingerprint: true,
            runInTransaction: tx,
          };
          assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original, {}, originalDeps)).code, "PILOT_ADMIN_ALLOWLIST_REQUIRED");
          process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS = "1";
          assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original, {}, { ...originalDeps, adminRole: "staff" })).code, "PILOT_ADMIN_NOT_AUTHORIZED");
          process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED = "true";
          assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original, {}, originalDeps)).code, "PILOT_GATE_CLOSED");
          delete process.env.DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED;
          process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED = "true";
          assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original, {}, originalDeps)).code, "PILOT_GATE_CLOSED");
          delete process.env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED;
          const connB = await mysql.createConnection({ host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, database: db, allowPublicKeyRetrieval: true });
          const queryB = async (sql, params) => (await connB.query(sql, params))[0];
          const originalDepsB = {
            ...originalDeps,
            runInTransaction: async (work) => {
              await connB.beginTransaction();
              try {
                const result = await work(queryB);
                await (result?.ok === false ? connB.rollback() : connB.commit());
                return result;
              } catch (error) {
                await connB.rollback();
                throw error;
              }
            },
          };
          try {
            const raced = await Promise.all([
              persistOfficialFinanceDocument("domestic_invoice", original, {}, originalDeps),
              persistOfficialFinanceDocument("domestic_invoice", original, {}, originalDepsB),
            ]);
            assert.equal(raced.filter((item) => item.ok).length, 1, JSON.stringify(raced));
            assert.equal(raced.filter((item) => item.code === "DUPLICATE_DOCUMENT").length, 1, JSON.stringify(raced));
            assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'")).length, 1);
          } finally {
            await connB.end();
          }
          assert.equal((await persistOfficialFinanceDocument("domestic_invoice", original, {}, originalDeps)).code, "DUPLICATE_DOCUMENT");
          const [invoice] = await query("SELECT taxable_amount, gst_amount, total_amount, source_csv_sha256, source_pdf_sha256 FROM delhivery_courier_invoices WHERE invoice_reference = 'EPL26522705'");
          assert.deepEqual([invoice.taxable_amount, invoice.gst_amount, invoice.total_amount], ["442.00", "79.56", "521.56"]);
          assert.equal(invoice.source_csv_sha256, sha(original.csv));
          assert.equal(invoice.source_pdf_sha256, sha(original.pdf));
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
}
