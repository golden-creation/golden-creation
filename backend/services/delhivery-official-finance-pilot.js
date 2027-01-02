/**
 * Server-owned controlled official finance import.
 * Authorization is an explicit document manifest of type, identity and original hashes.
 * Global persist and provider-format flags stay OFF. Runtime stays default OFF.
 * Client-supplied hashes, identities and admin claims are ignored.
 */
import crypto from "node:crypto";
import { clean } from "./delhivery-finance-guards.js";
import { requireFinanceFile } from "./delhivery-finance-files.js";

export const DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED_ENV = "DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED";
export const DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED_ENV = "DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED";
export const DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS_ENV = "DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS";

export const OFFICIAL_FINANCE_WALLET_REPORT = Object.freeze({
  kind: "wallet_report",
  identity: "WalletReport-30_12_2026-20_48_05",
  filename: "WalletReport-30_12_2026-20_48_05.xlsx",
  fileSha256: "99fb052f2967271e3ed418015419c74cfaf6f8cee0c927034a4cde2769db653d",
  uniqueTransactions: 38,
  deductions: "1579.99",
  refunds: "977.53",
  recharge: "1000.00",
  reconciliationDifference: "0.00",
});

export const OFFICIAL_FINANCE_PILOT_DOCUMENT = Object.freeze({
  kind: "domestic_invoice",
  invoiceReference: "EPL26522705",
  identity: "EPL26522705",
  taxableAmount: "442.00",
  gstAmount: "79.56",
  totalAmount: "521.56",
  sourceRowCount: 5,
  reconciliationDifference: "0.00",
  csvSha256: "e765a2ba9e27131b57d1d563642a45031a0ea4897f058cf77c5b1d40d70a395f",
  pdfSha256: "c930c0fa60765842fe57c3ec6da01fb959aadf348fc317b256a7d96665887c20",
  preservedBatchId: 1,
});

export const OFFICIAL_FINANCE_DOCUMENT_MANIFEST = Object.freeze([
  Object.freeze({
    kind: "domestic_invoice",
    identity: "EPL26522705",
    csvSha256: OFFICIAL_FINANCE_PILOT_DOCUMENT.csvSha256,
    pdfSha256: OFFICIAL_FINANCE_PILOT_DOCUMENT.pdfSha256,
    taxableAmount: "442.00",
    gstAmount: "79.56",
    totalAmount: "521.56",
    sourceRowCount: 5,
    preservedBatchId: 1,
  }),
  Object.freeze({
    kind: "communication_vas",
    identity: "EPVASL26262078",
    csvSha256: "6491efbc6dc911273a7b831e3b24e5d08cee702f26ab087e3a163e907f6b5c0d",
    pdfSha256: "e8b42722af374df1d29ac0f823883de61dd67d1dd378e62a7a21a0d41e5d7a9a",
    taxableAmount: "12.50",
    gstAmount: "2.26",
    totalAmount: "14.76",
    sourceRowCount: 11,
    reconciliationDifference: "0.01",
  }),
  Object.freeze({
    kind: "protect_vas",
    identity: "EPVASPL2671645",
    csvSha256: "8cef65d52314fffc3de12d3c56e6d1b71a6d29e04092cc6ce6d6e830d6e98262",
    pdfSha256: "01433ce7831271727153ff5ced731c84a06ee055c898d54ca9f22d6c2621ea1b",
    taxableAmount: "11.33",
    gstAmount: "2.04",
    totalAmount: "13.37",
    sourceRowCount: 7,
    reconciliationDifference: "0.00",
  }),
  Object.freeze({
    kind: "wallet_report",
    identity: OFFICIAL_FINANCE_WALLET_REPORT.identity,
    fileSha256: OFFICIAL_FINANCE_WALLET_REPORT.fileSha256,
    uniqueTransactions: 38,
  }),
  Object.freeze({
    kind: "credit_debit_note",
    identity: "CD1737653843977",
    pdfSha256: "f6b897bc59ef53db3a6b9c8455e1b9a3c19404f298eb28c66ffe14f24dfb2976",
    classification: "lost_shipment_commercial_credit",
    amount: "199.00",
  }),
  Object.freeze({
    kind: "credit_debit_note",
    identity: "ROUNDS&E78241",
    pdfSha256: "da47a73a09262d9a5f10421e6fffa48b8f3030d5b8a799cd2529ad9bd9648432",
    classification: "short_excess_adjustment",
    amount: "3.54",
  }),
  Object.freeze({
    kind: "cod_remittance",
    identity: "R5193212026120100005",
    fileSha256: "909d17aab4861f38b71077d635d2da281e2061a1407a2e2e43f2a495009a2147",
    csvSha256: "c3aa559264f42756b4afc99683214e3765e2229b44fe93fc539e39d66f3cb6e1",
    amount: "900.00",
    sourceRowCount: 1,
  }),
]);

const PRIVILEGED_ROLES = Object.freeze(["super admin", "technical developer"]);
const INVOICE_KINDS = Object.freeze(["domestic_invoice", "communication_vas", "protect_vas"]);

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function refuse(code, message) {
  return { ok: false, code, message, persistEnabled: false, providerFormatVerified: false, officialFinancePilot: true };
}

export function isOfficialFinancePilotRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED_ENV]);
}

export function isOfficialFinancePilotGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED_ENV])
    || envFlagTrue(env?.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED);
}

export function officialFinancePilotAdminIds(env = process.env) {
  return String(env?.[DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS_ENV] || "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => /^\d+$/.test(value))
    .map((value) => Number(value));
}

export function officialFinancePilotAdminAllowlistConfigured(env = process.env) {
  return officialFinancePilotAdminIds(env).length > 0;
}

export function isOfficialFinancePilotAdmin(admin = {}, env = process.env) {
  const adminId = Number(admin?.id || admin?.adminId || 0);
  if (!(adminId > 0)) return false;
  const allowedIds = officialFinancePilotAdminIds(env);
  if (!allowedIds.length || !allowedIds.includes(adminId)) return false;
  const role = String(admin?.role || admin?.adminRole || "").trim().toLowerCase();
  return PRIVILEGED_ROLES.includes(role);
}

export function officialFinanceManifestFromDeps(deps = {}) {
  if (deps.isolatedFake === true && Array.isArray(deps.officialFinancePilotManifestOverride)) {
    return deps.officialFinancePilotManifestOverride;
  }
  return OFFICIAL_FINANCE_DOCUMENT_MANIFEST;
}

export function describeOfficialFinancePilotGates(env = process.env) {
  const runtimeEnabled = isOfficialFinancePilotRuntimeEnabled(env);
  const gateClosed = isOfficialFinancePilotGateClosed(env);
  const adminAllowlistConfigured = officialFinancePilotAdminAllowlistConfigured(env);
  return Object.freeze({
    officialFinancePilotAuthorized: true,
    officialFinancePilotKind: OFFICIAL_FINANCE_PILOT_DOCUMENT.kind,
    officialFinancePilotInvoice: OFFICIAL_FINANCE_PILOT_DOCUMENT.invoiceReference,
    officialFinancePilotRuntimeEnabled: runtimeEnabled,
    officialFinancePilotGateClosed: gateClosed,
    officialFinancePilotAdminAllowlistConfigured: adminAllowlistConfigured,
    officialFinancePilotExecutionEnabled: runtimeEnabled && !gateClosed && adminAllowlistConfigured,
    officialFinancePilotCsvSha256: OFFICIAL_FINANCE_PILOT_DOCUMENT.csvSha256,
    officialFinancePilotPdfSha256: OFFICIAL_FINANCE_PILOT_DOCUMENT.pdfSha256,
    officialFinancePilotTaxableAmount: OFFICIAL_FINANCE_PILOT_DOCUMENT.taxableAmount,
    officialFinancePilotGstAmount: OFFICIAL_FINANCE_PILOT_DOCUMENT.gstAmount,
    officialFinancePilotTotalAmount: OFFICIAL_FINANCE_PILOT_DOCUMENT.totalAmount,
    officialFinancePilotSourceRowCount: OFFICIAL_FINANCE_PILOT_DOCUMENT.sourceRowCount,
    officialFinancePilotManifest: OFFICIAL_FINANCE_DOCUMENT_MANIFEST.map((entry) => Object.freeze({
      kind: entry.kind,
      identity: entry.identity,
      csvSha256: entry.csvSha256 || null,
      pdfSha256: entry.pdfSha256 || null,
      fileSha256: entry.fileSha256 || null,
      preservedBatchId: entry.preservedBatchId || null,
    })),
    officialFinancePilotPreservedInvoice: OFFICIAL_FINANCE_PILOT_DOCUMENT.invoiceReference,
    officialFinancePilotPreservedBatchId: OFFICIAL_FINANCE_PILOT_DOCUMENT.preservedBatchId,
    financeImportPersistEnabled: false,
    providerFormatVerified: false,
    accountsPostingEnabled: false,
    automaticSettlementImportEnabled: false,
  });
}

export function hashOfficialFinancePilotFiles(files = {}, kind = "") {
  const hashes = {
    csvSha256: null,
    pdfSha256: null,
    fileSha256: null,
    walletSha256: null,
  };
  if (files.csv) hashes.csvSha256 = sha256(requireFinanceFile(files.csv, [".csv"], "Invoice CSV").buffer);
  if (files.pdf) hashes.pdfSha256 = sha256(requireFinanceFile(files.pdf, [".pdf"], "Document PDF").buffer);
  if (files.wallet) hashes.walletSha256 = sha256(requireFinanceFile(files.wallet, [".xlsx"], "WalletReport").buffer);
  if (files.file) {
    const extensions = kind === "wallet_report" ? [".xlsx"] : [".zip", ".csv"];
    hashes.fileSha256 = sha256(requireFinanceFile(files.file, extensions, "Finance file").buffer);
  }
  return hashes;
}

function hashesMatch(entry, hashes) {
  // ZIP remittances expose the inner CSV hash only after preview extraction.
  if (entry.csvSha256 && hashes.csvSha256 && hashes.csvSha256 !== entry.csvSha256) return false;
  if (entry.csvSha256 && !hashes.csvSha256 && !entry.fileSha256) return false;
  if (entry.pdfSha256 && hashes.pdfSha256 !== entry.pdfSha256) return false;
  if (entry.fileSha256 && hashes.fileSha256 !== entry.fileSha256) return false;
  return true;
}

export function findOfficialFinanceManifestEntry({ kind, files, hashes } = {}, deps = {}) {
  const resolved = hashes || hashOfficialFinancePilotFiles(files, kind);
  return officialFinanceManifestFromDeps(deps).find((entry) => entry.kind === clean(kind) && hashesMatch(entry, resolved)) || null;
}

export function officialFinancePilotDocumentFromDeps(deps = {}) {
  if (deps.isolatedFake === true && deps.officialFinancePilotDocumentOverride) {
    return { ...OFFICIAL_FINANCE_PILOT_DOCUMENT, ...deps.officialFinancePilotDocumentOverride };
  }
  return OFFICIAL_FINANCE_PILOT_DOCUMENT;
}

function requiredFilesPresent(kind, hashes) {
  if (INVOICE_KINDS.includes(kind)) return Boolean(hashes.csvSha256 && hashes.pdfSha256);
  if (kind === "credit_debit_note") return Boolean(hashes.pdfSha256);
  if (kind === "cod_remittance" || kind === "wallet_report") return Boolean(hashes.fileSha256);
  return false;
}

export function assertOfficialFinancePilotDocument({ kind, files, preview, metadata } = {}, deps = {}) {
  const documentKind = clean(kind);
  if (documentKind === "credit_debit_note" && preview?.note?.classification && /debit/i.test(preview.note.classification + " " + (preview.document?.pdf?.title || ""))) {
    return refuse("DEBIT_NOTE_FORMAT_UNVERIFIED", "Debit note format is not verified.");
  }
  if (!["domestic_invoice", "communication_vas", "protect_vas", "wallet_report", "credit_debit_note", "cod_remittance"].includes(documentKind)) {
    return refuse("PILOT_KIND_NOT_AUTHORIZED", "This official finance document type is not on the approved manifest.");
  }
  let hashes;
  try {
    hashes = hashOfficialFinancePilotFiles(files, documentKind);
  } catch (error) {
    return refuse(error.code || "PILOT_FILES_REQUIRED", error.message || "The approved original files are required.");
  }
  if (!requiredFilesPresent(documentKind, hashes)) {
    return refuse("PILOT_FILES_REQUIRED", "The approved original files are required.");
  }
  if (hashes.walletSha256 && hashes.walletSha256 !== OFFICIAL_FINANCE_WALLET_REPORT.fileSha256
    && !(deps.isolatedFake === true && deps.officialFinancePilotManifestOverride)) {
    return refuse("PILOT_HASH_MISMATCH", "Uploaded WalletReport does not match the approved original file.");
  }
  const isolatedOverride = deps.isolatedFake === true && (deps.officialFinancePilotDocumentOverride || deps.officialFinancePilotManifestOverride);
  let entry = findOfficialFinanceManifestEntry({ kind: documentKind, hashes }, deps);
  if (!entry && isolatedOverride && deps.officialFinancePilotDocumentOverride && documentKind === "domestic_invoice") {
    const expected = officialFinancePilotDocumentFromDeps(deps);
    if (hashes.csvSha256 === expected.csvSha256 && hashes.pdfSha256 === expected.pdfSha256) {
      entry = {
        kind: "domestic_invoice",
        identity: expected.invoiceReference || expected.identity,
        csvSha256: expected.csvSha256,
        pdfSha256: expected.pdfSha256,
        taxableAmount: expected.taxableAmount,
        gstAmount: expected.gstAmount,
        totalAmount: expected.totalAmount,
        sourceRowCount: expected.sourceRowCount,
      };
    }
  }
  if (!entry) {
    return refuse("PILOT_HASH_MISMATCH", "Uploaded files do not match an approved original document.");
  }
  if (preview) {
    const identity = clean(preview.document?.reference || preview.note?.memoNumber || preview.sourceFilename || "");
    if (identity !== entry.identity) {
      return refuse("PILOT_INVOICE_NOT_AUTHORIZED", "This document identity is not on the approved manifest.");
    }
    if (entry.sourceRowCount != null && Number(preview.rowCount) !== Number(entry.sourceRowCount)) {
      return refuse("PILOT_DOCUMENT_MISMATCH", "The approved document must keep its original source rows.");
    }
    if (INVOICE_KINDS.includes(documentKind)) {
      const csv = preview.totals?.csv || {};
      const pdf = preview.totals?.pdf || {};
      if (entry.taxableAmount && (csv.taxable !== entry.taxableAmount || pdf.taxable !== entry.taxableAmount)) {
        return refuse("PILOT_DOCUMENT_MISMATCH", "The approved document amounts do not match the authorized totals.");
      }
      if (documentKind === "domestic_invoice" && entry.gstAmount
        && (csv.gst !== entry.gstAmount || pdf.gst !== entry.gstAmount || csv.total !== entry.totalAmount || pdf.total !== entry.totalAmount)) {
        return refuse("PILOT_DOCUMENT_MISMATCH", "The approved domestic invoice amounts do not match the authorized totals.");
      }
      if (documentKind !== "domestic_invoice" && entry.totalAmount && pdf.total !== entry.totalAmount) {
        return refuse("PILOT_DOCUMENT_MISMATCH", "The approved invoice amounts do not match the authorized totals.");
      }
    }
    if (documentKind === "credit_debit_note") {
      if (preview.note?.classification !== entry.classification || preview.note?.amount !== entry.amount) {
        return refuse("PILOT_DOCUMENT_MISMATCH", "The approved credit note does not match the authorized identity.");
      }
      if (/debit/i.test(preview.document?.pdf?.title || "") || preview.note?.noteType === "debit") {
        return refuse("DEBIT_NOTE_FORMAT_UNVERIFIED", "Debit note format is not verified.");
      }
    }
    if (documentKind === "cod_remittance") {
      const remittanceId = clean(metadata?.remittanceId || preview.metadata?.remittanceId || preview.document?.reference);
      if (remittanceId !== entry.identity) {
        return refuse("PILOT_INVOICE_NOT_AUTHORIZED", "This remittance identity is not on the approved manifest.");
      }
      if (entry.amount && preview.totals?.csv?.amountPayable !== entry.amount) {
        return refuse("PILOT_DOCUMENT_MISMATCH", "The approved remittance amount does not match.");
      }
      if (entry.csvSha256 && preview.files?.csvSha256 !== entry.csvSha256) {
        return refuse("PILOT_HASH_MISMATCH", "The remittance CSV does not match the approved original file.");
      }
    }
    if (documentKind === "wallet_report") {
      if (Number(preview.uniqueTransactions) !== Number(entry.uniqueTransactions || preview.uniqueTransactions)) {
        return refuse("PILOT_DOCUMENT_MISMATCH", "The approved WalletReport transaction count does not match.");
      }
    }
  }
  return { ok: true, hashes, document: entry };
}

export function assertOfficialFinancePilotPersistAllowed(deps = {}) {
  if (deps.automatic === true) {
    return refuse("AUTOMATIC_FINANCE_IMPORT_DISABLED", "Automatic finance import stays disabled.");
  }
  const env = deps.env || process.env;
  if (!isOfficialFinancePilotRuntimeEnabled(env) && deps.isolatedFake !== true) {
    return refuse("PROVIDER_FORMAT_UNVERIFIED", "Finance import persistence requires server-owned provider format verification.");
  }
  if (deps.isolatedFake === true && deps.officialFinancePilotOverride !== true && !isOfficialFinancePilotRuntimeEnabled(env)) {
    return refuse("PROVIDER_FORMAT_UNVERIFIED", "Finance import persistence requires server-owned provider format verification.");
  }
  if (isOfficialFinancePilotGateClosed(env) && deps.isolatedFake !== true) {
    return refuse("PILOT_GATE_CLOSED", "The official finance pilot kill-switch is closed.");
  }
  if (deps.isolatedFake === true && deps.officialFinancePilotGateClosed === true) {
    return refuse("PILOT_GATE_CLOSED", "The official finance pilot kill-switch is closed.");
  }
  const admin = { id: deps.adminId, role: deps.adminRole, adminId: deps.adminId, adminRole: deps.adminRole };
  const isolatedOverride = deps.isolatedFake === true && deps.officialFinancePilotOverride === true;
  if (isolatedOverride) {
    if (!(Number(deps.adminId) > 0)) {
      return refuse("PILOT_ADMIN_NOT_AUTHORIZED", "The official finance pilot requires an approved owner or admin.");
    }
  } else {
    if (!officialFinancePilotAdminAllowlistConfigured(env)) {
      return refuse("PILOT_ADMIN_ALLOWLIST_REQUIRED", "The official finance pilot requires an explicitly approved owner or admin ID.");
    }
    if (!isOfficialFinancePilotAdmin(admin, env)) {
      return refuse("PILOT_ADMIN_NOT_AUTHORIZED", "The official finance pilot requires an approved owner or admin.");
    }
  }
  return {
    ok: true,
    persistEnabled: true,
    providerFormatVerified: false,
    officialFinancePilot: true,
    document: officialFinancePilotDocumentFromDeps(deps),
    manifest: officialFinanceManifestFromDeps(deps),
  };
}
