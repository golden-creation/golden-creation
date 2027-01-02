import assert from "node:assert/strict";
import test from "node:test";

import {
  HOMEPAGE_SECTION_KEYS,
  addHomepageSectionProduct,
  assignBestsellersSlot,
  buildBestsellersSavePayload,
  canPublishBestsellersVisible,
  emptyHomepageSectionDraft,
  hasDuplicateBestsellers,
  moveBestsellersSlot,
  productIdsFromSlots,
  removeHomepageSectionProduct,
  slotsFromConfig,
} from "./homepageBestsellersUi.js";

test("homepage slotsFromConfig keeps every assigned product and does not pad to five", () => {
  const slots = slotsFromConfig({
    slots: [
      { position: 1, productId: 9, product: { id: 9, name: "Pen" } },
      { position: 2, productId: 10, product: { id: 10, name: "Pad" } },
    ],
  });
  assert.equal(slots.length, 2);
  assert.equal(slots[0].productId, 9);
  assert.equal(slots[1].productId, 10);
});

test("homepage product list supports add, remove, search assignment and reorder", () => {
  let slots = slotsFromConfig({
    slots: [
      { productId: 1, product: { id: 1, name: "A" } },
      { productId: 2, product: { id: 2, name: "B" } },
    ],
  });
  assert.throws(() => assignBestsellersSlot(slots, 1, { id: 1, name: "A" }), /already selected/i);
  slots = addHomepageSectionProduct(slots, { id: 3, name: "C" }, "Our Bestsellers");
  assert.deepEqual(productIdsFromSlots(slots), [1, 2, 3]);
  slots = moveBestsellersSlot(slots, 0, 2);
  assert.deepEqual(productIdsFromSlots(slots), [2, 3, 1]);
  slots = removeHomepageSectionProduct(slots, 1);
  assert.deepEqual(productIdsFromSlots(slots), [2, 1]);
});

test("visible homepage publish requires at least one unique product", () => {
  const slots = slotsFromConfig({
    slots: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((id) => ({ productId: id, product: { id } })),
  });
  assert.equal(canPublishBestsellersVisible(slots, true), true);
  assert.equal(canPublishBestsellersVisible([], true), false);
  assert.equal(canPublishBestsellersVisible(slots.slice(0, 3), true), true);
  assert.equal(hasDuplicateBestsellers(slots), false);
  assert.deepEqual(buildBestsellersSavePayload(slots, true).productIds, [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
  ]);
  assert.deepEqual(buildBestsellersSavePayload(slots, true, [440, 71], { browseCollectionSlug: null }), {
    visible: true,
    productIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    browseCategoryIds: [440, 71],
    browseCategoryId: 440,
    browseCollectionSlug: null,
  });
});

test("STEP 39-O2 keeps independent section drafts and four section keys", () => {
  assert.deepEqual(HOMEPAGE_SECTION_KEYS, ["bestsellers", "writing", "desk", "art"]);
  const draft = emptyHomepageSectionDraft({ key: "writing", visible: false });
  assert.equal(draft.key, "writing");
  assert.equal(draft.visible, false);
  assert.equal(draft.slots.length, 0);
  assert.equal(draft.dirty, false);
});
