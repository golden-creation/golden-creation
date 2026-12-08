import assert from "node:assert/strict";
import test from "node:test";
import { inspectProductImage, isProductImageFolder } from "../services/product-image-content.js";

function jpeg() {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}
function png() {
  const body = Buffer.alloc(37);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(body);
  body.writeUInt32BE(13, 8);
  body.write("IHDR", 12);
  body.writeUInt32BE(1, 16);
  body.writeUInt32BE(1, 20);
  body.write("IEND", 29);
  return body;
}
function gif() {
  return Buffer.concat([Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x3b])]);
}
function webp() {
  const body = Buffer.alloc(30);
  body.write("RIFF", 0);
  body.write("WEBP", 8);
  body.write("VP8X", 12);
  body[24] = 0;
  body[27] = 0;
  return body;
}

test("product folders are the only image-content boundary", () => {
  assert.equal(isProductImageFolder("products"), true);
  assert.equal(isProductImageFolder("products/variants"), true);
  assert.equal(isProductImageFolder("blog"), false);
  assert.equal(isProductImageFolder("documents"), false);
});

test("valid product image formats pass and mismatched type is rejected", () => {
  assert.equal(inspectProductImage(jpeg(), "a.jpg", "image/jpeg").format, "jpeg");
  assert.equal(inspectProductImage(png(), "a.png", "image/png").format, "png");
  assert.equal(inspectProductImage(gif(), "a.gif", "image/gif").format, "gif");
  assert.equal(inspectProductImage(webp(), "a.webp", "image/webp").format, "webp");
  assert.throws(() => inspectProductImage(jpeg(), "a.jpg", "image/png"), /does not match/);
  assert.throws(() => inspectProductImage(Buffer.from("not an image"), "notes.jpg", "image/jpeg"), /not a valid/);
  assert.throws(() => inspectProductImage(Buffer.from("plain"), "notes.jpg", "text/plain"), /not a valid/);
  assert.throws(() => inspectProductImage(Buffer.from([0x89, 0x50, 0x4e, 0x47]), "cut.png", "image/png"), /not a valid/);
  assert.throws(() => inspectProductImage(Buffer.from([0xff, 0xd8, 0xff]), "cut.jpg", "image/jpeg"), /not a valid/);
  assert.throws(() => inspectProductImage(Buffer.alloc(0), "empty.jpg", "image/jpeg"), /empty/);
  assert.throws(() => inspectProductImage(Buffer.alloc(5 * 1024 * 1024 + 1, 1), "big.jpg", "image/jpeg"), /5 MB/);
});
