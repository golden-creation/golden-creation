/** Official finance storage on disposable isolated databases only. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import {
  createOfficialFinanceContext,
  listOfficialFinanceDiscrepancies,
  listOfficialFinanceImports,
  loadOfficialFinanceTotals,
  persistOfficialFinanceDocument,
  resolveOfficialWalletOverlap,
} from "../services/delhivery-finance-official-store.js";
import { loadOfficialLedger, summarizeOfficialLedger } from "../services/delhivery-finance-official-ledger.js";
import { previewOfficialFinanceDocument } from "../services/delhivery-finance-official.js";
import * as fx from "./delhivery-official-finance-fixtures.js";

const sqlFile = (name) => fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
const MIGRATION = "delhivery-finance-official-format-migration.sql";
const PERSIST_MIGRATION = "delhivery-official-finance-persist-migration.sql";
const secret = process.env.GC_MARIADB_ROOT_SECRET || "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
const engines = [
  { name: "MariaDB", port: Number(process.env.GC_MARIADB_PORT || 3312), password: process.env.GC_MARIADB_PASSWORD || (fs.existsSync(secret) ? fs.readFileSync(secret, "utf8").trim() : null) },
  { name: "MySQL", port: Number(process.env.GC_MYSQL_PORT || 3308), password: process.env.GC_MYSQL_PASSWORD || "" },
];

test("official finance migration changes no data and drops no tables", () => {
  const body = sqlFile(MIGRATION).split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(body, /\b(DROP\s+(TABLE|COLUMN|DATABASE)|TRUNCATE|DELETE|INSERT|UPDATE|MODIFY)\b/i);
});

test("official persist migration changes no data and drops no tables", () => {
  const body = sqlFile(PERSIST_MIGRATION).split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(body, /\b(DROP\s+(TABLE|COLUMN|DATABASE)|TRUNCATE|DELETE|INSERT|UPDATE|MODIFY)\b/i);
  assert.match(body, /CREATE TABLE IF NOT EXISTS delhivery_official_expense_ledger/);
  assert.match(body, /CREATE TABLE IF NOT EXISTS delhivery_official_overlap_resolutions/);
});

for (const engine of engines) {
  test(`official finance storage on isolated ${engine.name}`, { timeout: 90000 }, async (t) => {
    if (engine.password == null || engine.port === 3306) return t.skip("isolated database is not configured");
    let conn;
    try {
      conn = await mysql.createConnection({ host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, multipleStatements: true, allowPublicKeyRetrieval: true, connectTimeout: 3000 });
    } catch {
      return t.skip(`isolated ${engine.name} is not reachable`);
    }
    const db = "gc_official_finance_itest";
    const query = async (sql, params) => (await conn.query(sql, params))[0];
    const deps = {
      isolatedFake: true,
      providerFormatVerifiedOverride: true,
      adminId: 7,
      runInTransaction: async (work) => {
        await conn.beginTransaction();
        try {
          const result = await work(query);
          await (result?.ok === false ? conn.rollback() : conn.commit());
          return result;
        } catch (error) {
          await conn.rollback();
          throw error;
        }
      },
    };
    try {
      await query(`DROP DATABASE IF EXISTS ${db}; CREATE DATABASE ${db}; USE ${db};`);
      for (const file of ["delhivery-courier-expense-migration.sql", "delhivery-parcel-expense-migration.sql", "delhivery-accounts-migration.sql",
        "delhivery-finance-reconciliation-f78-migration.sql", "delhivery-invoice-charge-line-awb-unique-f38a-migration.sql",
        "delhivery-shipment-migration.sql", "delhivery-reverse-booking-migration.sql"]) await query(sqlFile(file));
      await query(`CREATE TABLE orders (id INT PRIMARY KEY, order_number VARCHAR(40), payment_method VARCHAR(40), order_status VARCHAR(40), cod_due DECIMAL(12,2));
        CREATE TABLE return_requests (id INT PRIMARY KEY, order_id INT);`);
      for (const n of [1, 2, 3, 4, 5, 6]) {
        await query("INSERT INTO orders VALUES (?, ?, 'Full COD', 'Delivered', 500)", [900 + n, String(900 + n)]);
        if (n === 3) {
          await query("INSERT INTO delhivery_reverse_requests (order_id, forward_awb, reverse_reference, reverse_awb, approval_status, request_status) VALUES (?, 'X', 'R1', ?, 'approved', 'booked')", [900 + n, fx.AWB(n)]);
          continue;
        }
        await query(`INSERT INTO delhivery_shipments (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount,
          pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status) VALUES (?, ?, ?, ?, 'P1', 'surface', 'cod', 500, 'L', 100, 1, 1, 1, 'booked')`,
        [900 + n, String(900 + n), `B${n}`, fx.AWB(n)]);
      }
      await query("INSERT INTO return_requests VALUES (8, 906)");
      await query("INSERT INTO delhivery_courier_invoices (id, invoice_reference, total_amount) VALUES (500, 'LEGACY1', 10)");
      await query("INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number) VALUES (500, 'forward', 10, 'LEGACYAWB')");

      const ctx = createOfficialFinanceContext(query);
      const domestic = { csv: fx.domesticCsv(), pdf: await fx.domesticPdf() };
      assert.equal((await loadOfficialFinanceTotals(query)).installed, false);
      const before = await previewOfficialFinanceDocument("domestic_invoice", domestic, {}, ctx);
      assert.equal(before.awbMatch.matchedCount, 3);
      assert.equal((await previewOfficialFinanceDocument("credit_debit_note", { pdf: await fx.lostPdf() }, {}, ctx)).duplicates.storageChecked, false);

      assert.equal((await loadOfficialFinanceTotals(query, { awb: fx.AWB(1), settlementStatus: "unsettled" })).installed, false);
      for (const [kind, files, meta] of [
        ["communication_vas", { csv: fx.vasCsv(fx.commRows()), pdf: await fx.commPdf() }, {}],
        ["protect_vas", { csv: fx.vasCsv(fx.protectRows()), pdf: await fx.protectPdf() }, {}],
        ["cod_remittance", { file: fx.codZip() }, fx.COD_META],
      ]) {
        const unmigrated = await previewOfficialFinanceDocument(kind, files, meta, ctx);
        assert.equal(unmigrated.valid, true, JSON.stringify(unmigrated.validationErrors));
        assert.ok(unmigrated.awbMatch.matchedCount > 0);
      }

      await query(sqlFile(MIGRATION));
      await query(sqlFile(MIGRATION));
      await query(sqlFile(PERSIST_MIGRATION));
      await query(sqlFile(PERSIST_MIGRATION));
      await assert.rejects(query("INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number) VALUES (500, 'forward', 10, 'LEGACYAWB')"), { code: "ER_DUP_ENTRY" });

      await query("DROP TABLE delhivery_official_expense_ledger");
      await assert.rejects(persistOfficialFinanceDocument("domestic_invoice", domestic, {}, deps), { code: "ER_NO_SUCH_TABLE" });
      assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPLTEST0001'")).length, 0);
      assert.equal((await query("SELECT l.id FROM delhivery_invoice_charge_lines l JOIN delhivery_courier_invoices i ON i.id = l.invoice_id WHERE i.invoice_reference = 'EPLTEST0001'")).length, 0);
      await query(sqlFile(PERSIST_MIGRATION));

      const raceFiles = { csv: fx.domesticCsv([fx.domesticRow({ awb: "99990000000099", dl: 10000, serial_number: "EPLTESTRACE", order: "SYN-RACE" })]), pdf: await fx.domesticPdf({ number: "EPLTESTRACE", sub: "100.00", half: "9.00", total: "118.00" }) };
      const connB = await mysql.createConnection({ host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, database: db, allowPublicKeyRetrieval: true });
      const queryB = async (sql, params) => (await connB.query(sql, params))[0];
      const depsB = {
        ...deps,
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
          persistOfficialFinanceDocument("domestic_invoice", raceFiles, {}, deps),
          persistOfficialFinanceDocument("domestic_invoice", raceFiles, {}, depsB),
        ]);
        assert.equal(raced.filter((item) => item.ok).length, 1, JSON.stringify(raced));
        assert.ok(raced.some((item) => ["DUPLICATE_DOCUMENT", "DOCUMENT_INVALID"].includes(item.code)), JSON.stringify(raced));
        assert.equal((await query("SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = 'EPLTESTRACE'")).length, 1);
      } finally {
        await connB.end();
      }

      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", { csv: domestic.csv }, {}, deps)).code, "PDF_REQUIRED");
      const held = { csv: fx.domesticCsv([fx.domesticRow({ awb: fx.AWB(6), dl: 10000 })]) };
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", held, {}, deps)).code, "PROTECTED_RECORD");
      const unknownFiles = { csv: fx.domesticCsv([fx.domesticRow({ awb: fx.AWB(9), dl: 10000, serial_number: "EPLTEST0009" })]), pdf: await fx.domesticPdf({ number: "EPLTEST0009", sub: "100.00", half: "9.00", total: "118.00" }) };
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", unknownFiles, {}, { ...deps, previewFingerprint: "deadbeef" })).code, "PREVIEW_MISMATCH");
      const unknownStored = await persistOfficialFinanceDocument("domestic_invoice", unknownFiles, {}, deps);
      assert.equal(unknownStored.ok, true, JSON.stringify(unknownStored));
      assert.deepEqual(unknownStored.unmatchedAwbs, [fx.AWB(9)]);
      const [unmatchedLine] = await query("SELECT order_id, awb_number FROM delhivery_invoice_charge_lines WHERE awb_number = ?", [fx.AWB(9)]);
      assert.equal(unmatchedLine.order_id, null);

      const stored = await persistOfficialFinanceDocument("domestic_invoice", domestic, {}, { ...deps, previewFingerprint: before.previewFingerprint });
      assert.equal(stored.ok, true, JSON.stringify(stored));
      assert.equal(stored.inserted, 8);
      assert.ok(stored.ledgerInserted > 0);
      assert.equal((await persistOfficialFinanceDocument("domestic_invoice", domestic, {}, deps)).code, "DOCUMENT_INVALID");
      const again = await previewOfficialFinanceDocument("domestic_invoice", { csv: fx.domesticCsv(fx.domesticRows().map((r) => ({ ...r, serial_number: "EPLTEST0002" }))) }, {}, ctx);
      assert.equal(again.duplicates.count, 8);

      const comm = { csv: fx.vasCsv(fx.commRows()), pdf: await fx.commPdf() };
      assert.equal((await persistOfficialFinanceDocument("communication_vas", comm, {}, deps)).inserted, 4);
      assert.equal((await persistOfficialFinanceDocument("protect_vas", { csv: fx.vasCsv(fx.protectRows()), pdf: await fx.protectPdf() }, {}, deps)).inserted, 2);
      const [invoice] = await query("SELECT * FROM delhivery_courier_invoices WHERE invoice_reference = 'EPVASLTEST01'");
      assert.deepEqual([invoice.total_amount, invoice.source_total_amount, invoice.rounding_difference, invoice.source_cgst_amount], ["6.50", "6.49", "0.01", "0.51"]);
      const [source] = await query("SELECT * FROM delhivery_invoice_source_rows WHERE invoice_id = ? AND source_row = 1", [invoice.id]);
      assert.deepEqual([source.cgst_amount, source.total_amount, source.provider_timestamp], ["0.14", "1.77", "2026-01-05 10:00:00.123456"]);
      assert.equal((await query("SELECT id FROM delhivery_invoice_rounding_differences WHERE invoice_id = ?", [invoice.id])).length, 6);

      assert.equal((await persistOfficialFinanceDocument("credit_debit_note", { pdf: await fx.lostPdf() }, {}, deps)).code, "WALLET_CHECK_REQUIRED");
      assert.equal((await persistOfficialFinanceDocument("credit_debit_note", { pdf: await fx.lostPdf(), wallet: await fx.walletXlsx() }, {}, deps)).ok, true);
      const [note] = await query("SELECT * FROM delhivery_finance_notes");
      assert.deepEqual([note.wallet_match_status, note.wallet_reference, Number(note.wallet_match_verified)], ["possible_match", null, 0]);
      await query(`INSERT INTO delhivery_wallet_transactions (wallet_reference, transaction_type, amount, awb_number, match_status, verified) VALUES ('SYN-TXN-1', 'credit', 250.00, ?, 'unmatched', 0)`, [fx.AWB(4)]);
      assert.equal((await resolveOfficialWalletOverlap({ memoNumber: "CDSYN0001", walletReference: "SYN-TXN-1", evidenceBasis: "same_amount" }, deps)).code, "OVERLAP_EVIDENCE_REQUIRED");
      assert.equal((await resolveOfficialWalletOverlap({ memoNumber: "CDSYN0001", walletReference: "SYN-TXN-1", evidenceBasis: "operator_evidence", evidenceNote: "Claim credit checked against wallet report" }, deps)).ok, true);
      const [resolved] = await query("SELECT wallet_match_status, wallet_reference, wallet_match_verified FROM delhivery_finance_notes");
      assert.deepEqual([resolved.wallet_match_status, resolved.wallet_reference, Number(resolved.wallet_match_verified)], ["verified_match", "SYN-TXN-1", 1]);

      const cod = await persistOfficialFinanceDocument("cod_remittance", { file: fx.codZip() }, fx.COD_META, deps);
      assert.equal(cod.ok, true, JSON.stringify(cod));
      const [entry] = await query("SELECT e.*, b.provider_status FROM delhivery_settlement_entries e JOIN delhivery_settlement_batches b ON b.id = e.batch_id");
      assert.deepEqual([Number(entry.bank_verified), entry.entry_status, entry.provider_status, entry.provider_order_reference], [0, "bank_verification_pending", "Completed", "SYN-5"]);
      const [receivable] = await query("SELECT settled_amount FROM delhivery_cod_receivables");
      assert.equal(receivable.settled_amount, "0.00");
      const reused = await previewOfficialFinanceDocument("cod_remittance", { file: fx.upload("x.csv", fx.codCsvText()) }, { ...fx.COD_META, remittanceId: "R99999999990002" }, ctx);
      assert.equal(reused.duplicates.count, 2);

      const totals = await loadOfficialFinanceTotals(query);
      assert.equal(totals.installed, true);
      assert.equal(totals.codPending, "500.00");
      assert.equal(totals.rounding, "0.01");
      assert.equal(totals.credits.length, 1);
      const byAwb = await loadOfficialFinanceTotals(query, { awb: fx.AWB(5) });
      assert.deepEqual([byAwb.codPending, byAwb.charges.length, byAwb.credits.length, Number(byAwb.gst)], ["500.00", 0, 0, 0]);
      const byOrder = await loadOfficialFinanceTotals(query, { orderNumber: "901" });
      assert.equal(byOrder.codPending, "0.00");
      // Domestic 19.80 + communication 0.56 + Protect 0.36.
      assert.deepEqual([byOrder.gst, Number(byOrder.rounding)], ["20.72", 0]);
      assert.equal(byOrder.charges.find((c) => c.category === "communication_vas").amount, "3.00");
      await query("UPDATE delhivery_finance_notes SET awb_number = ?", [fx.AWB(3)]);
      assert.equal((await loadOfficialFinanceTotals(query, { orderNumber: "903" })).credits.length, 1);
      const [status] = await query("SELECT settlement_status FROM delhivery_cod_receivables");
      assert.equal((await loadOfficialFinanceTotals(query, { settlementStatus: status.settlement_status, orderNumber: "905" })).codPending, "500.00");
      assert.equal((await loadOfficialFinanceTotals(query, { settlementStatus: "settled" })).codPending, "0.00");
      const inRange = await loadOfficialFinanceTotals(query, { from: "2026-01-15", to: "2026-01-15" });
      assert.deepEqual([inRange.rounding, inRange.credits.length], ["0.01", 0]);
      const outOfRange = await loadOfficialFinanceTotals(query, { from: "2026-02-01" });
      assert.deepEqual([outOfRange.charges.length, Number(outOfRange.gst)], [0, 0]);
      const ledger = await loadOfficialLedger(query);
      const summary = summarizeOfficialLedger(ledger.rows);
      assert.equal(ledger.installed, true);
      assert.ok(ledger.rows.some((row) => row.direction === "expense"));
      assert.ok(ledger.rows.some((row) => row.direction === "credit"));
      assert.equal(summary.walletUsedAsExpense, false);
      assert.equal(summary.codRemittancesCounted, false);
      assert.equal((await query("SELECT id FROM delhivery_courier_expenses")).length, 0);
      assert.equal(ledger.rows.some((row) => /wallet|cod|recharge|remittance/i.test(`${row.source_kind} ${row.category}`)), false);
      const expenseTaxable = ledger.rows.filter((row) => row.direction === "expense").reduce((sum, row) => sum + Number(row.taxable_amount), 0);
      const chargeTotal = Number((await query("SELECT COALESCE(SUM(amount), 0) AS total FROM delhivery_invoice_charge_lines WHERE charge_category IS NOT NULL"))[0].total);
      assert.equal(expenseTaxable.toFixed(2), chargeTotal.toFixed(2));
      await query(`INSERT INTO delhivery_wallet_transactions (wallet_reference, transaction_type, amount, match_status, verified) VALUES ('SYN-RECHARGE-1', 'recharge', 1000.00, 'unmatched', 0)`);
      assert.equal((await loadOfficialLedger(query)).rows.length, ledger.rows.length);
      const imports = await listOfficialFinanceImports(query);
      assert.ok(imports.rows.length >= 5);
      const discrepancies = await listOfficialFinanceDiscrepancies(query, { type: "cod_pending" });
      assert.ok(discrepancies.rows.length >= 1);
      assert.ok((await listOfficialFinanceDiscrepancies(query, { type: "unmatched_awb" })).rows.some((row) => row.awb === fx.AWB(9)));
      assert.equal((await query("SELECT id FROM delhivery_finance_events")).length, 8);
    } finally {
      await query(`DROP DATABASE IF EXISTS ${db}`).catch(() => {});
      await conn.end();
    }
  });
}
