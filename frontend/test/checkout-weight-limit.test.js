import test from "node:test";
import assert from "node:assert/strict";
import {
  checkoutWeightBlocked,
  checkoutWeightMessage,
  formatCheckoutChargeableWeight,
  CHECKOUT_WEIGHT_LIMIT_MESSAGE,
  MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS,
} from "../src/lib/checkoutWeightLimit.js";

test("exactly 20 kg remains allowed and anything above is blocked", () => {
  assert.equal(MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS, 20000);
  assert.equal(checkoutWeightBlocked({ allowed: true, chargeableWeightGrams: 20000 }), false);
  assert.equal(checkoutWeightBlocked({ allowed: true, chargeableWeightGrams: 19999 }), false);
  assert.equal(checkoutWeightBlocked({ allowed: false, chargeableWeightGrams: 20001, reason: "checkout_weight_limit_exceeded" }), true);
});

test("missing chargeable weight is never treated as zero and does not block closed-gate checkout", () => {
  assert.equal(checkoutWeightBlocked(null), true);
  assert.equal(checkoutWeightBlocked({ allowed: true, chargeableWeightGrams: null }), false);
  assert.equal(checkoutWeightBlocked({ allowed: true, chargeableWeightGrams: 0 }), true);
  assert.equal(
    checkoutWeightBlocked({
      allowed: true,
      chargeableWeightGrams: null,
      actualWeightGrams: 670,
      reason: "packaging_no_suitable_fit",
    }),
    false
  );
});

test("overweight carts show the reduce-quantity message", () => {
  assert.equal(
    checkoutWeightMessage({
      allowed: false,
      chargeableWeightGrams: 20001,
      reason: "checkout_weight_limit_exceeded",
      message: CHECKOUT_WEIGHT_LIMIT_MESSAGE,
    }),
    CHECKOUT_WEIGHT_LIMIT_MESSAGE
  );
  assert.equal(formatCheckoutChargeableWeight({ chargeableWeightGrams: 20000 }), "20 kg");
});
