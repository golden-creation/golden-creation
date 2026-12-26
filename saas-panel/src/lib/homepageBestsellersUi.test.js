import assert from "node:assert/strict";
import test from "node:test";

import {
  BESTSELLERS_SLOT_COUNT,
  HOMEPAGE_SECTION_KEYS,
  assignBestsellersSlot,
  buildBestsellersSavePayload,
  canPublishBestsellersVisible,
  emptyHomepageSectionDraft,
  hasDuplicateBestsellers,
  moveBestsellersSlot,
  productIdsFromSlots,
  slotsFromConfig,
} from "./homepageBestsellersUi.js";

test("STEP 39-M slotsFromConfig pads to five positions", () => {
  const slots = slotsFromConfig({
    slots: [{ position: 1, productId: 9, product: { id: 9, name: "Pen" } }],
  });
  assert.equal(slots.length, BESTSELLERS_SLOT_COUNT);
  assert.equal(slots[0].productId, 9);
  assert.equal(slots[4].productId, null);
});

test("STEP 39-M rejects duplicate slot assignment and supports reorder", () => {
  let slots = slotsFromConfig({
    slots: [
      { productId: 1, product: { id: 1, name: "A" } },
      { productId: 2, product: { id: 2, name: "B" } },
    ],
  });
  assert.throws(() => assignBestsellersSlot(slots, 1, { id: 1, name: "A" }), /already selected/i);
  slots = moveBestsellersSlot(slots, 0, 1);
  assert.deepEqual(productIdsFromSlots(slots), [2, 1]);
});

test("STEP 39-M publish gate requires five unique products when visible", () => {
  const slots = slotsFromConfig({
    slots: [1, 2, 3, 4, 5].map((id) => ({ productId: id, product: { id } })),
  });
  assert.equal(canPublishBestsellersVisible(slots, true), true);
  assert.equal(canPublishBestsellersVisible(slots.slice(0, 3), true), false);
  assert.equal(hasDuplicateBestsellers(slots), false);
  assert.deepEqual(buildBestsellersSavePayload(slots, true), {
    visible: true,
    productIds: [1, 2, 3, 4, 5],
  });
  assert.deepEqual(buildBestsellersSavePayload(slots, true, [440, 71], { browseCollectionSlug: null }), {
    visible: true,
    productIds: [1, 2, 3, 4, 5],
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
  assert.equal(draft.slots.length, 5);
  assert.equal(draft.dirty, false);
});
