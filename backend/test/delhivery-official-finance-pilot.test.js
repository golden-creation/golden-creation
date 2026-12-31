/** Official finance first-import pilot. Synthetic fixtures only. */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
} from "../services/delhivery-finance-guards.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import { persistInvoiceImport } from "../services/delhivery-invoice-import.js";
import { persistWalletImport } from "../services/delhivery-wallet-reconciliation.js";
import { persistCodSettlementImport } from "../services/delhivery-cod-settlement.js";
import fs from "node:fs";
import { persistOfficialFinanceDocument, resolveOfficialWalletOverlap } from "../services/delhivery-finance-official-store.js";
import {
  OFFICIAL_FINANCE_PILOT_DOCUMENT,
  assertOfficialFinancePilotDocument,
  assertOfficialFinancePilotPersistAllowed,
  describeOfficialFinancePilotGates,
  hashOfficialFinancePilotFiles,
} from "../services/delhivery-official-finance-pilot.js";
import * as fx from "./delhivery-official-finance-fixtures.js";

const sha = (file) => crypto.createHash("sha256").update(file.buffer).digest("hex");

test("global finance writers stay closed while the pilot is described", async () => {
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  const gates = describeOfficialFinancePilotGates({});
  assert.equal(gates.officialFinancePilotAuthorized, true);
  assert.equal(gates.officialFinancePilotInvoice, "EPL26522705");
  assert.equal(gates.officialFinancePilotRuntimeEnabled, false);
  assert.equal(gates.officialFinancePilotAdminAllowlistConfigured, false);
  assert.equal(gates.officialFinancePilotExecutionEnabled, false);
  assert.equal(gates.financeImportPersistEnabled, false);
  assert.equal(gates.providerFormatVerified, false);
  assert.equal((await persistOfficialFinanceDocument("domestic_invoice", {}, {}, { runInTransaction: () => { throw new Error("must not run"); } })).code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal((await resolveOfficialWalletOverlap({}, { runInTransaction: () => { throw new Error("must not run"); } })).code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal((await persistInvoiceImport(async () => [], [], {})).code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal((await persistWalletImport(async () => [], [], {})).code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal((await persistCodSettlementImport(async () => [], [], {})).code, "PROVIDER_FORMAT_UNVERIFIED");
});

test("pilot persist stays closed until runtime, admin and files match", async () => {
  const csv = fx.domesticCsv();
  const pdf = await fx.domesticPdf();
  assert.equal(assertOfficialFinancePilotPersistAllowed({}).code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal(assertOfficialFinancePilotPersistAllowed({
    env: { DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true" },
    adminId: 1,
    adminRole: "Super Admin",
  }).code, "PILOT_ADMIN_ALLOWLIST_REQUIRED");
  assert.equal(assertOfficialFinancePilotPersistAllowed({
    env: { DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true", DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS: "1" },
    adminId: 1,
    adminRole: "staff",
  }).code, "PILOT_ADMIN_NOT_AUTHORIZED");
  assert.equal(assertOfficialFinancePilotPersistAllowed({
    env: { DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true", DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS: "2" },
    adminId: 1,
    adminRole: "Super Admin",
  }).code, "PILOT_ADMIN_NOT_AUTHORIZED");
  assert.equal(assertOfficialFinancePilotPersistAllowed({
    env: {
      DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true",
      DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS: "1",
      DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED: "true",
    },
    adminId: 1,
    adminRole: "Super Admin",
  }).code, "PILOT_GATE_CLOSED");
  assert.equal(assertOfficialFinancePilotPersistAllowed({
    env: {
      DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true",
      DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS: "1",
      DELHIVERY_FINANCE_IMPORT_GATE_CLOSED: "true",
    },
    adminId: 1,
    adminRole: "Super Admin",
  }).code, "PILOT_GATE_CLOSED");
  assert.equal(assertOfficialFinancePilotPersistAllowed({
    env: { DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true", DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS: "1" },
    adminId: 1,
    adminRole: "Super Admin",
    automatic: true,
  }).code, "AUTOMATIC_FINANCE_IMPORT_DISABLED");
  const allowed = assertOfficialFinancePilotPersistAllowed({
    env: { DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED: "true", DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS: "1" },
    adminId: 1,
    adminRole: "Super Admin",
  });
  assert.equal(allowed.ok, true);
  assert.equal(assertOfficialFinancePilotDocument({ kind: "communication_vas", files: { csv, pdf } }).code, "PILOT_HASH_MISMATCH");
  assert.equal(assertOfficialFinancePilotDocument({ kind: "credit_debit_note", files: { pdf } }).code, "PILOT_HASH_MISMATCH");
  assert.equal(assertOfficialFinancePilotDocument({ kind: "cod_remittance", files: {} }).code, "PILOT_FILES_REQUIRED");
  assert.equal(assertOfficialFinancePilotDocument({ kind: "wallet_report", files: {} }).code, "PILOT_FILES_REQUIRED");
  assert.equal(assertOfficialFinancePilotDocument({ kind: "domestic_invoice", files: { csv, pdf } }).code, "PILOT_HASH_MISMATCH");
  assert.equal(assertOfficialFinancePilotDocument({ kind: "debit_note", files: { pdf } }).code, "PILOT_KIND_NOT_AUTHORIZED");
  assert.equal(hashOfficialFinancePilotFiles({ csv, pdf }).csvSha256, sha(csv));
  assert.notEqual(sha(csv), OFFICIAL_FINANCE_PILOT_DOCUMENT.csvSha256);
  const originalCsv = "D:\\Downloads\\I103228120261216060616_1797605045.csv";
  const originalPdf = "D:\\Downloads\\INVOICE_EPL26522705.pdf";
  if (fs.existsSync(originalCsv) && fs.existsSync(originalPdf)) {
    const original = {
      csv: { originalname: "I103228120261216060616_1797605045.csv", buffer: fs.readFileSync(originalCsv) },
      pdf: { originalname: "INVOICE_EPL26522705.pdf", buffer: fs.readFileSync(originalPdf) },
    };
    const matched = assertOfficialFinancePilotDocument({ kind: "domestic_invoice", files: original });
    assert.equal(matched.ok, true);
    assert.equal(matched.hashes.csvSha256, OFFICIAL_FINANCE_PILOT_DOCUMENT.csvSha256);
    assert.equal(matched.hashes.pdfSha256, OFFICIAL_FINANCE_PILOT_DOCUMENT.pdfSha256);
    assert.equal(OFFICIAL_FINANCE_PILOT_DOCUMENT.invoiceReference, "EPL26522705");
  }
  const remaining = [
    ["communication_vas", "D:\\Downloads\\EPVASL26262078.csv", "D:\\Downloads\\INVOICE_EPVASL26262078.pdf"],
    ["protect_vas", "D:\\Downloads\\EPVASPL2671645.csv", "D:\\Downloads\\INVOICE_EPVASPL2671645.pdf"],
  ];
  for (const [kind, csvPath, pdfPath] of remaining) {
    if (!fs.existsSync(csvPath) || !fs.existsSync(pdfPath)) continue;
    const files = {
      csv: { originalname: csvPath.split("\\").pop(), buffer: fs.readFileSync(csvPath) },
      pdf: { originalname: pdfPath.split("\\").pop(), buffer: fs.readFileSync(pdfPath) },
    };
    assert.equal(assertOfficialFinancePilotDocument({ kind, files }).ok, true);
  }
  const walletPath = "D:\\Downloads\\WalletReport-30_12_2026-20_48_05.xlsx";
  if (fs.existsSync(walletPath)) {
    assert.equal(assertOfficialFinancePilotDocument({
      kind: "wallet_report",
      files: { file: { originalname: "WalletReport-30_12_2026-20_48_05.xlsx", buffer: fs.readFileSync(walletPath) } },
    }).ok, true);
  }
  for (const pdfPath of ["D:\\Downloads\\INVOICE_CD1737653843977.pdf", "D:\\Downloads\\INVOICE_ROUNDS&E78241.pdf"]) {
    if (!fs.existsSync(pdfPath)) continue;
    assert.equal(assertOfficialFinancePilotDocument({
      kind: "credit_debit_note",
      files: { pdf: { originalname: pdfPath.split("\\").pop(), buffer: fs.readFileSync(pdfPath) } },
    }).ok, true);
  }
  const zipPath = "D:\\Downloads\\R5193212026120100005.zip";
  if (fs.existsSync(zipPath)) {
    assert.equal(assertOfficialFinancePilotDocument({
      kind: "cod_remittance",
      files: { file: { originalname: "R5193212026120100005.zip", buffer: fs.readFileSync(zipPath) } },
    }).ok, true);
  }
});

test("client claims cannot open the official finance pilot", () => {
  const blocked = assertOfficialFinancePilotPersistAllowed({
    env: {},
    adminId: 1,
    adminRole: "Super Admin",
    providerFormatVerified: true,
    officialFinancePilot: true,
    invoiceReference: "EPL26522705",
  });
  assert.equal(blocked.code, "PROVIDER_FORMAT_UNVERIFIED");
});
