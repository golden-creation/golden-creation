/**
 * Server-owned first-import pilot for one official domestic invoice.
 * Global persist and provider-format flags stay OFF. Runtime stays default OFF.
 * Client-supplied hashes, invoice numbers and admin claims are ignored.
 */
import crypto from "node:crypto";
import { clean } from "./delhivery-finance-guards.js";
import { requireFinanceFile } from "./delhivery-finance-files.js";

export const DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED_ENV = "DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED";
export const DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED_ENV = "DELHIVERY_OFFICIAL_FINANCE_PILOT_GATE_CLOSED";
export const DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS_ENV = "DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS";

export const OFFICIAL_FINANCE_PILOT_DOCUMENT = Object.freeze({
  kind: "domestic_invoice",
  invoiceReference: "EPL26522705",
  taxableAmount: "442.00",
  gstAmount: "79.56",
  totalAmount: "521.56",
  sourceRowCount: 5,
  reconciliationDifference: "0.00",
  csvSha256: "e765a2ba9e27131b57d1d563642a45031a0ea4897f058cf77c5b1d40d70a395f",
  pdfSha256: "c930c0fa60765842fe57c3ec6da01fb959aadf348fc317b256a7d96665887c20",
});

const PRIVILEGED_ROLES = Object.freeze(["super admin", "technical developer"]);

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
    financeImportPersistEnabled: false,
    providerFormatVerified: false,
    accountsPostingEnabled: false,
    automaticSettlementImportEnabled: false,
  });
}

export function hashOfficialFinancePilotFiles(files = {}) {
  const csv = files.csv ? requireFinanceFile(files.csv, [".csv"], "Invoice CSV") : null;
  const pdf = files.pdf ? requireFinanceFile(files.pdf, [".pdf"], "Invoice PDF") : null;
  return {
    csvSha256: csv ? sha256(csv.buffer) : null,
    pdfSha256: pdf ? sha256(pdf.buffer) : null,
  };
}

export function officialFinancePilotDocumentFromDeps(deps = {}) {
  if (deps.isolatedFake === true && deps.officialFinancePilotDocumentOverride) {
    return { ...OFFICIAL_FINANCE_PILOT_DOCUMENT, ...deps.officialFinancePilotDocumentOverride };
  }
  return OFFICIAL_FINANCE_PILOT_DOCUMENT;
}

export function assertOfficialFinancePilotDocument({ kind, files, preview } = {}, deps = {}) {
  const expected = officialFinancePilotDocumentFromDeps(deps);
  if (clean(kind) !== expected.kind) {
    return refuse("PILOT_KIND_NOT_AUTHORIZED", "The official finance pilot allows only the approved domestic invoice.");
  }
  let hashes;
  try {
    hashes = hashOfficialFinancePilotFiles(files);
  } catch (error) {
    return refuse(error.code || "PILOT_FILES_REQUIRED", error.message || "The official finance pilot needs the approved PDF and CSV.");
  }
  if (!hashes.csvSha256 || !hashes.pdfSha256) {
    return refuse("PILOT_FILES_REQUIRED", "The official finance pilot needs the approved PDF and CSV.");
  }
  if (hashes.csvSha256 !== expected.csvSha256 || hashes.pdfSha256 !== expected.pdfSha256) {
    return refuse("PILOT_HASH_MISMATCH", "Uploaded files do not match the approved original PDF and CSV.");
  }
  if (preview) {
    if (clean(preview.document?.reference) !== expected.invoiceReference) {
      return refuse("PILOT_INVOICE_NOT_AUTHORIZED", "The official finance pilot allows only the approved domestic invoice.");
    }
    if (Number(preview.rowCount) !== Number(expected.sourceRowCount)) {
      return refuse("PILOT_DOCUMENT_MISMATCH", "The approved domestic invoice must keep its five source rows.");
    }
    const csv = preview.totals?.csv || {};
    const pdf = preview.totals?.pdf || {};
    if (csv.taxable !== expected.taxableAmount || pdf.taxable !== expected.taxableAmount
      || csv.gst !== expected.gstAmount || pdf.gst !== expected.gstAmount
      || csv.total !== expected.totalAmount || pdf.total !== expected.totalAmount
      || preview.reconciliation?.totalDifference !== expected.reconciliationDifference) {
      return refuse("PILOT_DOCUMENT_MISMATCH", "The approved domestic invoice amounts do not match the authorized totals.");
    }
  }
  return { ok: true, hashes, document: expected };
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
  };
}
