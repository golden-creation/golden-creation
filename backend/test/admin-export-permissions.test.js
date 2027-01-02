import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const routes = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../routes/admin.routes.js"),
  "utf8"
);

test("admin export permission checks always receive arrays", () => {
  const exportReturns = [...routes.matchAll(/if \(path\.startsWith\("\/exports\/[^"]+"\)\) return ([^;]+);/g)];
  assert.ok(exportReturns.length >= 10);
  for (const match of exportReturns) {
    assert.match(match[1], /^\["[a-z_]+"\]$/);
  }
  assert.match(routes, /if \(path\.startsWith\("\/exports\/website-products"\)\) return \["products"\];/);
  assert.match(routes, /const permissions = Array\.isArray\(required\) \? required : required \? \[required\] : \[\];/);
  assert.match(routes, /permissions\.some\(\(permission\) => assignedPermissions\.includes\(permission\)\)/);
});
