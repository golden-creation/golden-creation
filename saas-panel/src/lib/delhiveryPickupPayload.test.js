import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildPickupRequestPayload } from "./delhiveryAdminUi.js";

test("pickup preview and submit send identifiers only", () => {
  const payload = buildPickupRequestPayload({
    pickup: { pickupDate: "2027-01-05", pickupTime: "13:00", manifestReference: " GC-MF-1 " },
    selectedShipments: [{ id: 9, pickupLocation: "Hub", awbNumber: "48351010000009", bookingStatus: "booked" }],
  });
  assert.deepEqual(payload, { pickupLocation: "Hub", pickupDate: "2027-01-05", pickupTime: "13:00:00", manifestReference: "GC-MF-1", shipmentIds: [9] });
  const page = fs.readFileSync(new URL("../pages/DelhiveryManagement.jsx", import.meta.url), "utf8");
  assert.match(page, /previewDelhiveryPickup\(buildPickupRequestPayload\(/);
  assert.match(page, /const payload = buildPickupRequestPayload\(/);
});
