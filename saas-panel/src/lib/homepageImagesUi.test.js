import assert from "node:assert/strict";
import test from "node:test";

import {
  HOMEPAGE_IMAGE_SLOT_KEYS,
  applyLibraryItemToDraft,
  applyUploadedMediaToDraft,
  buildHomepageImageSavePayload,
  draftFromHomepageImageConfig,
  emptyHomepageImageDraft,
  markRestoreDefaultDraft,
  previewUrlForDraft,
  validateHomepageImageFile,
} from "./homepageImagesUi.js";

test("STEP 40-A image tabs cover hero and curated slots", () => {
  assert.deepEqual(HOMEPAGE_IMAGE_SLOT_KEYS, ["hero-banner", "curated-bundles"]);
  const draft = draftFromHomepageImageConfig(
    {
      key: "hero-banner",
      imageUrl: "https://cdn.example.com/hero.webp",
      isDefault: false,
      recommended: { label: "1200 × 900 px" },
    },
    "hero-banner"
  );
  assert.equal(draft.draftUrl, "https://cdn.example.com/hero.webp");
  assert.equal(draft.dirty, false);
  assert.equal(draft.isDefault, false);
});

test("STEP 40-A validates file type/size and builds save payloads", () => {
  assert.match(validateHomepageImageFile(null) || "", /Choose an image/i);
  assert.match(
    validateHomepageImageFile({ type: "image/gif", name: "x.gif", size: 10 }) || "",
    /JPG, JPEG, PNG, and WebP/i
  );
  assert.match(
    validateHomepageImageFile({
      type: "image/png",
      name: "big.png",
      size: 6 * 1024 * 1024,
    }) || "",
    /5 MB/i
  );
  assert.equal(
    validateHomepageImageFile({ type: "image/webp", name: "ok.webp", size: 1000 }),
    null
  );

  const uploaded = applyUploadedMediaToDraft(emptyHomepageImageDraft("curated-bundles"), {
    url: "https://cdn.example.com/c.webp",
    key: "homepage/curated-bundles/c.webp",
    width: 800,
    height: 800,
  });
  assert.deepEqual(buildHomepageImageSavePayload(uploaded), {
    restoreDefault: false,
    imageUrl: "https://cdn.example.com/c.webp",
    storageKey: "homepage/curated-bundles/c.webp",
    width: 800,
    height: 800,
  });

  const restored = markRestoreDefaultDraft(uploaded);
  assert.deepEqual(buildHomepageImageSavePayload(restored), {
    restoreDefault: true,
    imageUrl: null,
  });
});

test("STEP 40-A library select and preview prefer draft then default", () => {
  const draft = applyLibraryItemToDraft(emptyHomepageImageDraft("hero-banner"), {
    url: "https://cdn.example.com/lib.jpg",
    key: "k",
    width: 1200,
    height: 900,
  });
  assert.equal(previewUrlForDraft(draft, "/default.webp"), "https://cdn.example.com/lib.jpg");
  assert.equal(
    previewUrlForDraft(markRestoreDefaultDraft(draft), "/default.webp"),
    "/default.webp"
  );
});
