import assert from "node:assert/strict";
import test from "node:test";
import {
  PRODUCT_IMAGE_MAX_BYTES,
  appendGalleryImages,
  uploadProductImageBatch,
} from "./productImageBatch.js";

function file(name, { type = "image/jpeg", size = 32 } = {}) {
  return { name, type, size };
}

test("10 and 20 uploads all remain in one gallery update", async () => {
  for (const count of [10, 20]) {
    const files = Array.from({ length: count }, (_, index) => file(`image-${index + 1}.jpg`));
    const result = await uploadProductImageBatch(files, {
      upload: async (item) => ({ url: `http://media.test/${item.name}`, key: `products/${item.name}` }),
    });
    const gallery = appendGalleryImages([], result.uploaded.map((media) => ({ ...media, isNew: true })));
    assert.equal(result.errors.length, 0);
    assert.equal(gallery.images.length, count);
    assert.equal(result.summary, `Uploaded ${count} images`);
  }
});

test("new uploads are appended after existing images", async () => {
  const existing = Array.from({ length: 5 }, (_, index) => ({
    url: `http://media.test/existing-${index + 1}.png`,
    key: `existing-${index + 1}.png`,
  }));
  const files = Array.from({ length: 10 }, (_, index) => file(`new-${index + 1}.jpg`));
  const result = await uploadProductImageBatch(files, {
    existing,
    upload: async (item) => ({ url: `http://media.test/${item.name}`, key: `products/${item.name}` }),
  });
  const gallery = appendGalleryImages(existing, result.uploaded);
  assert.equal(gallery.images.length, 15);
  assert.equal(gallery.images[0].key, "existing-1.png");
  assert.equal(gallery.images[14].key, "products/new-10.jpg");
});

test("two consecutive batches keep every image", async () => {
  const first = await uploadProductImageBatch(
    [file("a.jpg"), file("b.jpg")],
    { upload: async (item) => ({ url: `http://media.test/${item.name}`, key: item.name }) }
  );
  let gallery = appendGalleryImages([], first.uploaded);
  const second = await uploadProductImageBatch(
    [file("c.jpg"), file("d.jpg")],
    { existing: gallery.images, upload: async (item) => ({ url: `http://media.test/${item.name}`, key: item.name }) }
  );
  gallery = appendGalleryImages(gallery.images, second.uploaded);
  assert.deepEqual(gallery.images.map((image) => image.key), ["a.jpg", "b.jpg", "c.jpg", "d.jpg"]);
});

test("a failed image does not stop later valid images", async () => {
  const result = await uploadProductImageBatch(
    [file("ok-1.jpg"), file("bad.jpg"), file("ok-2.jpg")],
    {
      upload: async (item) => {
        if (item.name === "bad.jpg") throw new Error("simulated failure");
        return { url: `http://media.test/${item.name}`, key: item.name };
      },
    }
  );
  assert.deepEqual(result.uploaded.map((image) => image.key), ["ok-1.jpg", "ok-2.jpg"]);
  assert.deepEqual(result.errors, ["bad.jpg: simulated failure"]);
  assert.equal(result.summary, "Uploaded 2 of 3 images");
});

test("duplicate gallery urls are not added and the new object is removed", async () => {
  const removed = [];
  const existing = [{ url: "http://media.test/same.jpg", key: "kept.jpg" }];
  const result = await uploadProductImageBatch([file("copy.jpg")], {
    existing,
    upload: async () => ({ url: "http://media.test/same.jpg", key: "new-orphan.jpg" }),
    removeNewUpload: async (key) => {
      removed.push(key);
    },
  });
  const gallery = appendGalleryImages(existing, result.uploaded);
  assert.equal(gallery.images.length, 1);
  assert.equal(gallery.images[0].key, "kept.jpg");
  assert.deepEqual(removed, ["new-orphan.jpg"]);
  assert.equal(result.errors[0], "copy.jpg is already in the gallery");
});

test("invalid files are reported without being uploaded", async () => {
  const uploaded = [];
  const result = await uploadProductImageBatch(
    [
      file("notes.txt", { type: "text/plain" }),
      file("huge.jpg", { size: PRODUCT_IMAGE_MAX_BYTES + 1 }),
      file("exact.jpg", { size: PRODUCT_IMAGE_MAX_BYTES }),
    ],
    {
      upload: async (item) => {
        uploaded.push(item.name);
        return { url: `http://media.test/${item.name}`, key: item.name };
      },
    }
  );
  assert.deepEqual(uploaded, ["exact.jpg"]);
  assert.equal(result.errors.length, 2);
  assert.equal(PRODUCT_IMAGE_MAX_BYTES, 5 * 1024 * 1024);
});

test("append keeps the primary image at the front", () => {
  const current = [
    { url: "http://media.test/primary.jpg", key: "primary" },
    { url: "http://media.test/second.jpg", key: "second" },
  ];
  const gallery = appendGalleryImages(current, [{ url: "http://media.test/third.jpg", key: "third" }]);
  assert.equal(gallery.images[0].key, "primary");
  assert.equal(gallery.images.length, 3);
});
