import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../scripts/ensure-admin-modules-schema.js", import.meta.url), "utf8");

test("a new website stock column is DECIMAL(20,6) and other quantity columns stay integers", () => {
  assert.match(source, /addColumnIfMissing\("products", "stock_quantity", "stock_quantity DECIMAL\(20,6\) NOT NULL DEFAULT 0"\)/);
  assert.equal(source.includes("stock_quantity INT"), false);
  assert.match(source, /product_variants[\s\S]*stock INT NOT NULL DEFAULT 0/);
});
