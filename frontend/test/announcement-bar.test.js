import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const componentSource = readFileSync(new URL("../src/components/AnnouncementBar.jsx", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const cssSource = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");

test("the store announcement is one fixed bottom ribbon", () => {
  assert.match(componentSource, /ORDERS BELOW ₹1,000/);
  assert.match(componentSource, /₹1,000–₹3,000 — FULL COD OR ONLINE PAYMENT/);
  assert.match(componentSource, /20% ADVANCE PAYMENT AND 80% COD/);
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
