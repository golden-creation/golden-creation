import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertSafeRemoteImageUrl,
  downloadPublicImage,
  isApprovedLocalMediaPath,
  isBlockedIpAddress,
} from "../services/remote-image-policy.js";

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const controller = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../controllers/admin-modules.controller.js"),
  "utf8"
);

function lookup(address) {
  return async () => [{ address, family: address.includes(":") ? 6 : 4 }];
}

test("blocks private, loopback, link-local, metadata, and credential destinations", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.4.4", "192.168.1.9", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1"]) {
    assert.equal(isBlockedIpAddress(address), true, address);
  }
  assert.equal(isBlockedIpAddress("93.184.216.34"), false);
  const lookups = [];
  const trackingLookup = async (hostname) => {
    lookups.push(hostname);
    return [{ address: "127.0.0.1", family: 4 }];
  };
  await assert.rejects(() => assertSafeRemoteImageUrl("http://user:pass@example.com/a.jpg", { lookupImpl: trackingLookup }), /credentials/);
  assert.equal(lookups.length, 0);
  for (const url of [
    "http://127.0.0.1/a.jpg",
    "http://localhost/a.jpg",
    "http://2130706433/a.jpg",
    "http://169.254.169.254/latest/meta-data",
    "http://metadata.google.internal/computeMetadata/v1/",
    "file:///etc/passwd",
    "http://[::1]/a.jpg",
    "http://[fd12:3456::1]/a.jpg",
  ]) {
    await assert.rejects(() => assertSafeRemoteImageUrl(url, { lookupImpl: lookup("93.184.216.34") }), /blocked|not allowed|must use HTTP|not valid/);
  }
  await assert.rejects(
    () => assertSafeRemoteImageUrl("https://rebind.example/a.jpg", { lookupImpl: trackingLookup }),
    /blocked network/
  );
});

test("validates every redirect and accepts only a real supported image", async () => {
  await assert.rejects(() => downloadPublicImage("https://cdn.example/a.jpg", {
    lookupImpl: lookup("93.184.216.34"),
    requestImpl: async () => ({
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data" },
      buffer: jpeg,
    }),
  }), /blocked|not allowed/);

  await assert.rejects(() => downloadPublicImage("https://cdn.example/a.jpg", {
    lookupImpl: lookup("93.184.216.34"),
    requestImpl: async () => ({ status: 200, headers: { "content-type": "image/jpeg" }, buffer: Buffer.from("<html></html>") }),
  }), /supported image/);

  await assert.rejects(() => downloadPublicImage("https://cdn.example/a.jpg", {
    lookupImpl: lookup("93.184.216.34"),
    maxRedirects: 1,
    requestImpl: async () => ({ status: 302, headers: { location: "https://cdn.example/b.jpg" }, buffer: jpeg }),
  }), /redirected too many/);

  await assert.rejects(() => downloadPublicImage("https://cdn.example/a.jpg", {
    lookupImpl: lookup("93.184.216.34"),
    maxBytes: 4,
    requestImpl: async () => ({ status: 200, headers: { "content-type": "image/png", "content-length": "99999999" }, buffer: png }),
  }), /size limit/);

  const saved = await downloadPublicImage("https://cdn.example/a.jpg", {
    lookupImpl: lookup("93.184.216.34"),
    requestImpl: async () => ({ status: 200, headers: { "content-type": "image/png" }, buffer: png }),
  });
  assert.equal(saved.contentType, "image/png");
});

test("root-relative imports stay on approved local media paths", () => {
  assert.equal(isApprovedLocalMediaPath("/images/product.jpg"), true);
  assert.equal(isApprovedLocalMediaPath("/uploads/a/b.png"), true);
  assert.equal(isApprovedLocalMediaPath("/media/gallery.webp"), true);
  for (const pathValue of ["/etc/passwd", "/images/../../secret", "//cdn.example/a.jpg", "/images/a\\b.jpg", "/%2e%2e/secret"]) {
    assert.equal(isApprovedLocalMediaPath(pathValue), false, pathValue);
  }
});

test("a failed remote image is not stored and existing gallery rows are merged", () => {
  const start = controller.indexOf("async function importRemoteImage");
  const end = controller.indexOf("async function mergeImportedProductImages");
  const source = controller.slice(start, end);
  assert.match(source, /catch \(error\) \{[\s\S]*return "";/);
  assert.equal(source.includes("return url;"), true);
  const merge = controller.slice(end, controller.indexOf("function splitImageList"));
  assert.match(merge, /seen\.has\(image\.url\)/);
  assert.match(merge, /INSERT INTO product_images/);
  assert.equal(merge.includes("DELETE FROM product_images"), false);
});
