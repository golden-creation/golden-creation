import test from "node:test";
import assert from "node:assert/strict";
import { resolveServerPackagingAssignment } from "../services/packaging-eligibility.js";
import { cartFitsCompletePackaging } from "../services/packaging-readiness.js";
import { PENDING_MEASUREMENT } from "../services/checkout-parcel.js";

const SMALL = {
  id: "BOX-S",
  name: "Small box",
  innerLength: 18,
  innerWidth: 12,
  innerHeight: 8,
  outerLength: 20,
  outerWidth: 15,
  outerHeight: 10,
  emptyWeight: 20,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "unverified",
  measurementVersion: 1,
};

const LARGE = {
  ...SMALL,
  id: "BOX-L",
  innerLength: 40,
  innerWidth: 30,
  innerHeight: 20,
  outerLength: 42,
  outerWidth: 32,
  outerHeight: 22,
  emptyWeight: 80,
};

const ITEM = {
  productId: 5173,
  quantity: 1,
  weight: 215,
  weightUnit: "g",
  dimensions: { length: 14, width: 2, height: 2, unit: "cm" },
  itemType: "Product",
};

function repository(rows) {
  return {
    async listAllPackaging() {
      return rows;
    },
  };
}

test("automatic selection picks the smallest suitable active box", async () => {
  const result = await resolveServerPackagingAssignment({
    items: [ITEM],
    repository: repository([LARGE, SMALL]),
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");
});

test("quantity that exceeds physical fit selects a larger box or fails closed", async () => {
  const many = { ...ITEM, quantity: 40 };
  const tooSmall = cartFitsCompletePackaging(
    [{ ...many, catalogDimensions: { lengthCm: 14, widthCm: 2, heightCm: 2 } }],
    SMALL
  );
  assert.equal(tooSmall.fits, false);

  const larger = await resolveServerPackagingAssignment({
    items: [many],
    repository: repository([SMALL, LARGE]),
  });
  assert.equal(larger.ok, true);
  assert.equal(larger.packagingId, "BOX-L");

  const none = await resolveServerPackagingAssignment({
    items: [many],
    repository: repository([SMALL]),
  });
  assert.equal(none.ok, false);
  assert.equal(none.reason, "packaging_no_suitable_fit");
  assert.equal(none.status, PENDING_MEASUREMENT);
});

test("multi-product quantity fit fails closed when one SKU exceeds empty-box capacity", async () => {
  const bulky = {
    productId: 88,
    quantity: 2,
    weight: 400,
    weightUnit: "g",
    dimensions: { length: 16, width: 10, height: 7, unit: "cm" },
    itemType: "Product",
  };
  const mixedTooMany = cartFitsCompletePackaging([bulky, ITEM], SMALL);
  assert.equal(mixedTooMany.fits, false);
  assert.equal(mixedTooMany.reason, "quantity_exceeds_packaging");

  const selected = await resolveServerPackagingAssignment({
    items: [bulky, ITEM],
    repository: repository([SMALL, LARGE]),
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.packagingId, "BOX-L");
});

test("missing product measurements never invent a box or shipping charge", async () => {
  const result = await resolveServerPackagingAssignment({
    items: [{ productId: 5173, quantity: 1, itemType: "Product", weight: 215, weightUnit: "g" }],
    repository: repository([SMALL]),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "dimensions_missing");
  assert.equal(result.packaging, null);
});
