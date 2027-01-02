import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const componentSource = readFileSync(new URL("../src/components/AnnouncementBar.jsx", import.meta.url), "utf8");
const copySource = readFileSync(new URL("../src/lib/shippingPolicyCopy.js", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const cssSource = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const homeSource = readFileSync(new URL("../src/pages/ConnectedHome.jsx", import.meta.url), "utf8");
const productSource = readFileSync(new URL("../src/pages/ConnectedProductDetail.jsx", import.meta.url), "utf8");
const policySource = readFileSync(new URL("../src/pages/PolicyPage.jsx", import.meta.url), "utf8");

test("the store announcement is one fixed bottom ribbon", () => {
  assert.match(componentSource, /CLOSED_GATE_ANNOUNCEMENT/);
  assert.match(componentSource, /useCheckoutShippingPolicyCopy/);
  assert.match(copySource, /ORDERS BELOW ₹1,000/);
  assert.match(copySource, /₹99 STANDARD DELIVERY/);
  assert.match(copySource, /FREE STANDARD DELIVERY ON ORDERS OF ₹1,000 AND ABOVE/);
  assert.equal(copySource.includes("CUSTOMER PAYS THE FULL VERIFIED SHIPPING CHARGE"), false);
  assert.match(copySource, /₹1,000–₹3,000 — FULL COD OR ONLINE PAYMENT/);
  assert.match(copySource, /20% ADVANCE PAYMENT AND 80% COD/);
  assert.equal(componentSource.includes("40 KM"), false);
  assert.equal(componentSource.includes("3%"), false);
  assert.equal((appSource.match(/<AnnouncementBar \/>/g) || []).length, 1);
  assert.match(cssSource, /position:\s*fixed/);
  assert.match(cssSource, /--gc-ribbon:\s*#FF6600/);
  assert.match(cssSource, /background:\s*var\(--gc-ribbon,\s*#FF6600\)/);
  assert.match(cssSource, /\.announcement-bar\s*\{[\s\S]*?color:\s*#ffffff/);
  assert.match(cssSource, /@keyframes announcement-scroll/);
  assert.match(cssSource, /translateX\(-50%\)/);
  assert.match(cssSource, /prefers-reduced-motion:\s*reduce/);
  assert.equal(componentSource.includes("setInterval"), false);
  assert.equal(cssSource.includes("setInterval"), false);
});

test("website shipping copy matches the active closed-gate billing policy", () => {
  assert.match(homeSource, /Fast Shipping/);
  assert.match(productSource, /Fast Express Delivery/);
  assert.match(policySource, /useCheckoutShippingPolicyCopy/);
  assert.match(copySource, /Orders below ₹1,000 pay ₹99 Standard delivery/);
  assert.match(copySource, /Orders of ₹1,000 and above receive free Standard delivery/);
  assert.match(copySource, /Orders above ₹1,000 receive Golden Creation contribution of up to ₹99/);
  assert.match(copySource, /ORDERS ABOVE ₹1,000 — GOLDEN CREATION CONTRIBUTES UP TO ₹99/);
  assert.match(copySource, /COD handling and GST/);
  assert.equal(copySource.includes("ORDERS OF ₹1,000 AND ABOVE — GOLDEN CREATION CONTRIBUTES UP TO ₹99"), false);
  assert.equal(homeSource.includes("Up to Rs 99 shipping support above Rs 1000"), false);
  assert.equal(productSource.includes("Up to Rs 99 above Rs 1000"), false);
  assert.equal(policySource.includes("CUSTOMER PAYS THE FULL VERIFIED SHIPPING CHARGE"), false);
  assert.equal(componentSource.includes("ACTIVATED_SHIPPING_ANNOUNCEMENT"), false);
});
