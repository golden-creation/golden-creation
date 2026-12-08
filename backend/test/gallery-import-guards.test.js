import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const remote = fs.readFileSync(path.join(root, "services/remote-media.service.js"), "utf8");
const controller = fs.readFileSync(path.join(root, "controllers/admin-modules.controller.js"), "utf8");
const fallback = fs.readFileSync(path.join(root, "controllers/product.fallback.controller.js"), "utf8");

test("remote image safety runs before an owned-storage shortcut", () => {
  const start = remote.indexOf("export async function copyRemoteImageToSpaces");
  const body = remote.slice(start, remote.indexOf("const sourceHash", start));
  assert.match(body, /await assertSafeRemoteImageUrl\(sourceUrl\);[\s\S]*storageKeyFromUrl\(sourceUrl\)/);
});

test("local gallery imports accept image files and keep the primary field for image-source rows", () => {
  const local = controller.slice(controller.indexOf("async function importRemoteImage"), controller.indexOf("async function mergeImportedProductImages"));
  assert.match(local, /png\|jpe\?g\|webp\|gif/);
  const imageLine = controller.slice(controller.indexOf("const image = variants.find"), controller.indexOf("const image = variants.find") + 120);
  assert.match(imageLine, /variant\.image/);
});

test("saving a reordered gallery keeps the image object metadata", () => {
  const start = fallback.indexOf("async function syncProductImageList");
  const body = fallback.slice(start, fallback.indexOf("async function adminRequest"));
  assert.equal(body.includes("primaryImage,\n    ...images"), false);
  assert.match(body, /listed\.unshift\(primaryImage\)/);
});
