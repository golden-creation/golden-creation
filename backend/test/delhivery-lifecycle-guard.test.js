import test from "node:test";
import assert from "node:assert/strict";
import { buildInternalManifest } from "../services/delhivery-label.js";
import { nextTrackingState } from "../services/delhivery-shipment-lifecycle.js";

const booked = { id: 1, orderNumber: "GC1", parcelReference: "1", awbNumber: "MOCK-1", bookingStatus: "booked", paymentMode: "prepaid", codAmount: 0, shippingMode: "surface", pickupLocation: "Warehouse", packedWeightGrams: 100 };

test("a mock AWB cannot enter a dispatch manifest", () => {
  assert.throws(() => buildInternalManifest([booked], { reference: "MF" }), { code: "MOCK_AWB_BLOCKED" });
});

test("tracking keeps a later delivery ahead of an older scan", () => {
  const existing = [{ awb: "MOCK-1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-07T10:00:00", location: "Delhi" }];
  const older = nextTrackingState(existing, [{ awb: "MOCK-1", rawStatus: "In Transit", statusType: "UD", scannedAt: "2026-12-07T09:00:00", location: "Delhi" }]);
  assert.equal(older.ok, false);
  const rto = nextTrackingState(existing, [{ awb: "MOCK-1", rawStatus: "RTO", statusType: "RTO", scannedAt: "2026-12-07T11:00:00", location: "Delhi" }]);
  assert.equal(rto.ok, true);
  assert.equal(rto.reconciliationRequired, true);
  assert.equal(rto.reversesOrder, false);
});
