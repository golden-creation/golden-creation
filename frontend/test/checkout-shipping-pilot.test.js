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
const cartSource = fs.readFileSync(path.join(root, "../src/pages/ConnectedCart.jsx"), "utf8");
const orderSuccessSource = fs.readFileSync(path.join(root, "../src/pages/OrderSuccess.jsx"), "utf8");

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

test("checkout and payment amounts display two decimal places", () => {
  const formatCheckoutCurrency = (amount) => new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount) || 0);
  const formatCatalogCurrency = (amount) => new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number(amount) || 0);
  assert.equal(formatCheckoutCurrency(49.01).includes("49.01"), true);
  assert.equal(formatCheckoutCurrency(42.01).includes("42.01"), true);
  assert.equal(formatCheckoutCurrency(7).includes("7.00"), true);
  assert.equal(formatCatalogCurrency(49.01).includes("49.01"), false);
  assert.match(apiSource, /export function formatCheckoutCurrency/);
  assert.match(apiSource, /minimumFractionDigits: digits/);
  assert.match(pageSource, /formatCheckoutCurrency/);
  assert.match(checkoutSource, /formatCheckoutCurrency/);
  assert.match(cartSource, /formatCheckoutCurrency/);
  assert.match(orderSuccessSource, /formatCheckoutCurrency/);
});

test("checkout payment sends the confirmed payable amount", () => {
  assert.match(checkoutSource, /confirmedTotalAmount/);
  assert.match(checkoutSource, /confirmedAmountOnline/);
});

test("restricted live checkout shows the shipping calculation error", () => {
  const totalsSource = fs.readFileSync(path.join(root, "../src/lib/checkoutTotals.js"), "utf8");
  assert.match(totalsSource, /Unable to calculate shipping charges/);
  assert.match(checkoutSource, /SHIPPING_CALCULATION_ERROR/);
});
