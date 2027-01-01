import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const appSource = fs.readFileSync(path.join(root, "../src/App.jsx"), "utf8");
const pageSource = fs.readFileSync(path.join(root, "../src/pages/CheckoutShippingPilot.jsx"), "utf8");
const apiSource = fs.readFileSync(path.join(root, "../src/lib/api.js"), "utf8");
const checkoutSource = fs.readFileSync(path.join(root, "../src/pages/ConnectedCheckout.jsx"), "utf8");

test("authenticated shipping pilot page stays separate from public checkout billing", () => {
  assert.match(appSource, /path="\/checkout\/shipping-pilot"/);
  assert.match(appSource, /CheckoutShippingPilot/);
  assert.match(apiSource, /\/customer\/checkout\/pilot-quote/);
  assert.match(apiSource, /\/customer\/checkout\/pilot-payment-preview/);
  assert.match(pageSource, /getCheckoutShippingPilotQuote/);
  assert.match(pageSource, /getCheckoutShippingPilotPaymentPreview/);
  assert.match(pageSource, /Actual cart totals/);
  assert.match(pageSource, /Separate policy examples/);
  assert.match(pageSource, /Private payment preview/);
  assert.match(pageSource, /Destination serviceable/);
  assert.match(pageSource, /Razorpay payable/);
  assert.match(pageSource, /Chargeable weight/);
  assert.match(pageSource, /underestimated/);
  assert.match(pageSource, /Do not enable live checkout until this underestimation is reviewed/);
  assert.match(pageSource, /does not create\s+an order or start a payment/);
  assert.equal(pageSource.includes("createRazorpayCheckoutOrder"), false);
  assert.equal(pageSource.includes("placeOrder"), false);
  assert.match(checkoutSource, /getCheckoutQuote/);
  assert.equal(checkoutSource.includes("getCheckoutShippingPilotQuote"), false);
  assert.equal(checkoutSource.includes("getCheckoutShippingPilotPaymentPreview"), false);
});
