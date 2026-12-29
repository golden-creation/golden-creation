import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  readShipmentUpdatePermission,
  shipmentUpdatePermissionAvailable,
} from "../src/lib/shipmentUpdatePermission.js";

const checkoutSource = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/pages/ConnectedCheckout.jsx"),
  "utf8"
);

test("checkout shipment updates stay off unless the customer explicitly opts in", () => {
  assert.deepEqual(readShipmentUpdatePermission({}, true), {
    shipmentUpdatesAsked: true,
    shipmentEmailUpdates: false,
    shipmentSmsUpdates: false,
  });
  assert.equal(readShipmentUpdatePermission({ shipmentEmailUpdates: true }, true).shipmentEmailUpdates, true);
  assert.equal(readShipmentUpdatePermission({ marketingConsent: true }, true).shipmentEmailUpdates, false);
  assert.equal(readShipmentUpdatePermission({ shipmentSmsUpdates: "yes" }, true).shipmentSmsUpdates, false);
});

test("checkout hides shipment permission until persistence is available", () => {
  assert.equal(shipmentUpdatePermissionAvailable(null), false);
  assert.equal(shipmentUpdatePermissionAvailable({}), false);
  assert.equal(shipmentUpdatePermissionAvailable({ shipmentUpdatePermissionAvailable: true }), true);
  assert.deepEqual(readShipmentUpdatePermission({ shipmentEmailUpdates: true }, false), {});
  assert.deepEqual(readShipmentUpdatePermission({ shipmentEmailUpdates: true }), {});
  assert.match(checkoutSource, /shipmentUpdatePermissionAvailable\(quote\) \? \(/);
  assert.match(checkoutSource, /delete checkoutCustomer\.shipmentEmailUpdates/);
});
