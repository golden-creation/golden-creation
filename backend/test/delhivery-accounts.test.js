import test from "node:test";
import assert from "node:assert/strict";
import { codReceivable, courierExpense, previewSettlementImport, settlementCsv } from "../services/delhivery-accounts.js";
import { releaseTrackingLock } from "../services/delhivery-tracking.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";

test("partial COD uses stored cod due and excludes the advance", () => {
  const row = codReceivable({ paymentMode: "partial-cod", orderTotal: "500.00", advance: "100.00", codDue: "400.00", parcels: [{ allocatedCod: "250.00" }, { allocatedCod: "150.00" }] });
  assert.equal(row.expectedCollection, "400.00");
  assert.equal(row.advance, "100.00");
  assert.equal(row.marksPaid, false);
});

test("prepaid is excluded and excess parcel allocation is rejected", () => {
  assert.equal(codReceivable({ paymentMode: "prepaid", orderTotal: "500.00", codDue: "0.00" }).expectedCollection, "0.00");
  assert.throws(() => codReceivable({ paymentMode: "cod", codDue: "100.00", parcels: [{ allocatedCod: "80.00" }, { allocatedCod: "30.00" }] }), /exceed/);
});

test("provider remittance is not a verified bank receipt", () => {
  const row = codReceivable({ paymentMode: "cod", codDue: "80.00", collected: "80.00", providerRemittance: "80.00", bankReceipt: "0.00" });
  assert.equal(row.status, "bank_verification_pending");
  assert.equal(row.verifiedBankReceipt, "0.00");
});

test("expenses keep GST and wallet separate and do not repeat forward shipping", () => {
  const row = courierExpense({ forward: "99.00", rto: "40.00", gst: "18.00", walletRecharge: "500.00", customerShipping: "99.00", rtoIncludesForward: true });
  assert.equal(row.forward, "0.00");
  assert.equal(row.total, "58.00");
  assert.equal(row.walletIncludedInExpense, false);
  assert.equal(row.shippingRecovery, "41.00");
  assert.equal(row.changesCustomerCharge, false);
});

test("import preview rejects unknown AWB, missing UTR and duplicate settlement", () => {
  const preview = previewSettlementImport([
    { awb: "UNKNOWN", settlementReference: "S1", remittance: "10.00" },
    { awb: "AWB1", settlementReference: "S2", utr: "UTR1", remittance: "10.00" },
    { awb: "AWB1", settlementReference: "S2", utr: "UTR1", remittance: "10.00" },
  ], ["AWB1"]);
  assert.deepEqual(preview.results.map((row) => row.ok), [false, true, false]);
  assert.equal(preview.posted, false);
  assert.match(settlementCsv([{ awb: "=cmd", order: "1", settlementReference: "S", utr: "U", remittance: "1.00" }]), /'=cmd/);
});

test("an expired scheduler owner cannot release the current lock", async () => {
  let owner = "new-process";
  const query = async (sql, params) => {
    if (sql.startsWith("UPDATE") && params[0] !== owner) return { affectedRows: 0 };
    if (sql.startsWith("UPDATE")) return { affectedRows: 1 };
    return [];
  };
  assert.equal(await releaseTrackingLock(query, "expired-process"), false);
  assert.equal(await releaseTrackingLock(query, "new-process"), true);
});

test("shipping access cannot open financial reconciliation", () => {
  const handlers = createDelhiveryAdminHandlers({ query: async () => [] });
  const denied = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  handlers.requireFinance({ admin: { id: 3, role: "staff", permissions: ["shipping"] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
});
