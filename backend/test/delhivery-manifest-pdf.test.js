import test from "node:test";
import assert from "node:assert/strict";
import { renderManifestPdf } from "../services/delhivery-manifest.js";

test("internal manifest PDF identifies itself and lists the shipment", async () => {
  const pdf = await renderManifestPdf({
    manifestReference: "GC-MF-TEST",
    createdAt: "2026-12-07",
    pickupLocation: "Warehouse",
    shippingMode: "surface",
    entries: [{ orderNumber: "GC1", awb: "TESTAWB", city: "Delhi", state: "Delhi", pin: "110001", paymentMode: "cod", codAmount: 10, packedWeightGrams: 100 }],
    totalOrders: 1,
    totalParcels: 1,
    totalPackedWeightGrams: 100,
    totalCodAmount: 10,
  });
  const text = pdf.toString("latin1").replace(/<([0-9A-Fa-f]+)>/g, (_, hex) => Buffer.from(hex, "hex").toString("latin1")).replace(/\s+-?\d+\s+/g, "");
  assert.match(text, /INTERNAL DISPATCH MANIFEST/);
  assert.match(text, /Golden Creation/);
  assert.match(text, /TESTAWB/);
  assert.equal(pdf.slice(0, 4).toString(), "%PDF");
});
