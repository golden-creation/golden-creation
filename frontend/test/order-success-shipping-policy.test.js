import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shippingPolicyCopy } from "../src/lib/shippingPolicyCopy.js";

const orderSuccessSource = readFileSync(new URL("../src/pages/OrderSuccess.jsx", import.meta.url), "utf8");
const checkoutSource = readFileSync(new URL("../src/pages/ConnectedCheckout.jsx", import.meta.url), "utf8");
const announcementSource = readFileSync(new URL("../src/components/AnnouncementBar.jsx", import.meta.url), "utf8");
const policySource = readFileSync(new URL("../src/pages/PolicyPage.jsx", import.meta.url), "utf8");
const hookSource = readFileSync(new URL("../src/lib/useCheckoutShippingPolicyCopy.js", import.meta.url), "utf8");

test("confirmation page shows the stored sequential order number for COD and online orders", () => {
  assert.match(orderSuccessSource, /sequentialOrderNo \|\| order\?\.sequential_order_no/);
  assert.match(orderSuccessSource, /getCustomerOrders/);
  assert.match(checkoutSource, /navigate\("\/order-success", \{ state: \{ order \} \}\)/);
});

test("live website copy stays on the closed-gate policy until shipping is activated", () => {
  const closed = shippingPolicyCopy();
  const activated = shippingPolicyCopy({ liveCheckoutShipping: true });
  assert.match(closed.announcement, /FREE STANDARD DELIVERY ON ORDERS OF ₹1,000 AND ABOVE/);
  assert.match(closed.shippingCharges.join(" "), /₹99 Standard delivery/);
  assert.match(activated.announcement, /ORDERS ABOVE ₹1,000 — GOLDEN CREATION CONTRIBUTES UP TO ₹99/);
  assert.equal(activated.announcement.includes("ORDERS OF ₹1,000 AND ABOVE — GOLDEN CREATION CONTRIBUTES UP TO ₹99"), false);
  assert.match(activated.shippingCharges.join(" "), /full applicable Standard courier charge/);
  assert.match(activated.shippingCharges.join(" "), /Orders of ₹1,000 or less pay the full applicable Standard courier charge/);
  assert.match(activated.shippingCharges.join(" "), /up to ₹99/);
  assert.match(activated.shippingCharges.join(" "), /COD handling and GST/);
  assert.match(activated.announcement, /INCLUDING COD HANDLING AND GST/);
  assert.match(announcementSource, /useCheckoutShippingPolicyCopy/);
  assert.match(policySource, /useCheckoutShippingPolicyCopy/);
  assert.equal(announcementSource.includes("ACTIVATED_SHIPPING_ANNOUNCEMENT"), false);
});

test("policy API failure shows neutral shipping text", () => {
  const unavailable = shippingPolicyCopy({ policyUnavailable: true });
  assert.match(unavailable.announcement, /SHIPPING CHARGES, IF APPLICABLE, ARE SHOWN BEFORE CHECKOUT IS COMPLETED/);
  assert.equal(unavailable.announcement.includes("₹99"), false);
  assert.equal(unavailable.announcement.includes("FREE STANDARD DELIVERY"), false);
  assert.equal(unavailable.announcement.includes("CONTRIBUTES UP TO ₹99"), false);
  assert.equal(unavailable.shippingCharges.join(" ").includes("₹99"), false);
  assert.equal(unavailable.shippingCharges.join(" ").includes("full applicable Standard courier charge"), false);
  assert.match(hookSource, /setPolicyState\("unknown"\)/);
  assert.match(hookSource, /policyUnavailable: policyState !== "live" && policyState !== "closed"/);
});
