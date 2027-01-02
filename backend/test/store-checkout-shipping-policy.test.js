import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkoutShippingIntegrationEnabled,
  describeCheckoutShippingReadiness,
} from "../services/delhivery-shipping-policy.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const storeRoutes = fs.readFileSync(path.join(root, "backend/routes/store.routes.js"), "utf8");
const storeController = fs.readFileSync(path.join(root, "backend/controllers/store.controller.js"), "utf8");
const frontendApi = fs.readFileSync(path.join(root, "frontend/src/lib/api.js"), "utf8");
const announcementSource = fs.readFileSync(path.join(root, "frontend/src/components/AnnouncementBar.jsx"), "utf8");
const policySource = fs.readFileSync(path.join(root, "frontend/src/pages/PolicyPage.jsx"), "utf8");

test("public checkout shipping policy follows the live billing gate", () => {
  const closed = describeCheckoutShippingReadiness({ DELHIVERY_CHECKOUT_ENABLED: "false" });
  assert.equal(closed.checkoutShippingLiveEnabled, false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(checkoutShippingIntegrationEnabled({
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_ACTIVATE: "false",
    DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true",
  }), false);
  assert.match(storeRoutes, /\/checkout-shipping-policy/);
  assert.match(storeController, /checkoutShippingLiveEnabled === true/);
  assert.match(storeController, /verified_courier/);
  assert.match(storeController, /closed_gate/);
  assert.match(frontendApi, /\/store\/checkout-shipping-policy/);
  assert.match(announcementSource, /useCheckoutShippingPolicyCopy/);
  assert.match(policySource, /useCheckoutShippingPolicyCopy/);
});
