import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assessChargeableWeightLimit,
  assertCheckoutWeightLimit,
  CHECKOUT_WEIGHT_LIMIT_EXCEEDED,
  CHECKOUT_WEIGHT_LIMIT_MESSAGE,
  evaluateCheckoutCartWeight,
  flattenCheckoutWeightItems,
  MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS,
} from "../services/checkout-weight-limit.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  splitConfirmedShippingContribution,
} from "../services/delhivery-shipping-policy.js";

const ENV = {
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};

const BOX = {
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
  measurementStatus: "verified",
  measurementVersion: 1,
};

const BULKY = {
  ...BOX,
  id: "BOX-BULK",
  innerLength: 48,
  innerWidth: 38,
  innerHeight: 48,
  outerLength: 50,
  outerWidth: 40,
  outerHeight: 50,
  emptyWeight: 20,
};

const PEN_BOX = {
  id: "PEN-BOX-001",
  name: "Small Pen Courier Box",
  innerLength: 14,
  innerWidth: 1.5,
  innerHeight: 1.5,
  outerLength: 20,
  outerWidth: 6,
  outerHeight: 4,
  emptyWeight: 2150,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "unverified",
  measurementVersion: 3,
};

function repository(rows) {
  return {
    async listAllPackaging() {
      return rows;
    },
  };
}

function item(overrides = {}) {
  return {
    productId: 1,
    quantity: 1,
    itemType: "Product",
    weight: 100,
    weightUnit: "g",
    dimensions: { length: 8, width: 6, height: 4, unit: "cm" },
    ...overrides,
  };
}

test("maximum checkout chargeable weight is 20000 grams and exactly 20 kg is allowed", async () => {
  assert.equal(MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS, 20000);
  assert.equal(assessChargeableWeightLimit(19999).allowed, true);
  assert.equal(assessChargeableWeightLimit(20000).allowed, true);
  const over = assessChargeableWeightLimit(20001);
  assert.equal(over.allowed, false);
  assert.equal(over.reason, CHECKOUT_WEIGHT_LIMIT_EXCEEDED);
  assert.equal(over.message, CHECKOUT_WEIGHT_LIMIT_MESSAGE);

  const allowed = await evaluateCheckoutCartWeight({
    items: [item({ weight: 18181 })],
    repository: repository([BOX]),
    env: ENV,
  });
  // 18181 g + 10% allowance = 19999.1 g, rounded up to 20000 g
  assert.equal(allowed.actualWeightGrams, 19999.1);
  assert.equal(allowed.chargeableWeightGrams, 20000);
  assert.equal(allowed.allowed, true);

  const blocked = await evaluateCheckoutCartWeight({
    items: [item({ weight: 18182 })],
    repository: repository([BOX]),
    env: ENV,
  });
  assert.equal(blocked.chargeableWeightGrams, 20001);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.message, CHECKOUT_WEIGHT_LIMIT_MESSAGE);
});

test("chargeable weight uses quantity, allowance and the greater of actual or volumetric weight", async () => {
  const quantity = await evaluateCheckoutCartWeight({
    items: [item({ quantity: 2, weight: 100 })],
    repository: repository([BOX]),
    env: ENV,
  });
  // actual = 100*2 + 50 allowance = 250; volumetric = (8*6*8)/5000*1000 = 76.8
  assert.equal(quantity.actualWeightGrams, 250);
  assert.equal(quantity.volumetricWeightGrams, 76.8);
  assert.equal(quantity.chargeableWeightGrams, 250);

  const volumetricOver = await evaluateCheckoutCartWeight({
    items: [item({
      weight: 100,
      dimensions: { length: 50, width: 40, height: 50.1, unit: "cm" },
    })],
    repository: repository([BULKY]),
    env: ENV,
  });
  assert.equal(volumetricOver.actualWeightGrams, 150);
  assert.ok(volumetricOver.volumetricWeightGrams > 20000);
  assert.equal(volumetricOver.chargeableWeightGrams, Math.ceil(volumetricOver.volumetricWeightGrams));
  assert.equal(volumetricOver.allowed, false);
});

test("reducing quantity restores checkout eligibility", async () => {
  const overweight = await evaluateCheckoutCartWeight({
    items: [item({ quantity: 2, weight: 12000 })],
    repository: repository([BOX]),
    env: ENV,
  });
  assert.equal(overweight.allowed, false);
  assert.equal(overweight.reason, CHECKOUT_WEIGHT_LIMIT_EXCEEDED);

  const restored = await evaluateCheckoutCartWeight({
    items: [item({ quantity: 1, weight: 12000 })],
    repository: repository([BOX]),
    env: ENV,
  });
  assert.equal(restored.actualWeightGrams, 13200);
  assert.equal(restored.chargeableWeightGrams, 13200);
  assert.equal(restored.allowed, true);
  assert.doesNotThrow(() => assertCheckoutWeightLimit(restored));
});

test("missing measurements are never treated as zero and do not block closed-gate checkout", async () => {
  const missingWeight = await evaluateCheckoutCartWeight({
    items: [item({ weight: null })],
    repository: repository([BOX]),
    env: ENV,
  });
  assert.equal(missingWeight.chargeableWeightGrams, null);
  assert.notEqual(missingWeight.chargeableWeightGrams, 0);
  assert.equal(missingWeight.allowed, true);
  assert.match(missingWeight.reason, /weight_missing_or_invalid|catalog_weight_incomplete|checkout_weight_measurement_incomplete|dimensions_missing/);
  assert.doesNotThrow(() => assertCheckoutWeightLimit(missingWeight));

  const missingDimensions = await evaluateCheckoutCartWeight({
    items: [item({ dimensions: null, weight: 670 })],
    repository: repository([BOX]),
    env: ENV,
  });
  assert.equal(missingDimensions.allowed, true);
  assert.equal(missingDimensions.chargeableWeightGrams, null);
  assert.notEqual(missingDimensions.actualWeightGrams, 0);
  assert.equal(missingDimensions.actualWeightGrams, 670);

  const missingPackagingWeight = await evaluateCheckoutCartWeight({
    items: [item()],
    repository: repository([{ ...BOX, emptyWeight: null }]),
    env: ENV,
  });
  assert.equal(missingPackagingWeight.allowed, true);
  assert.equal(missingPackagingWeight.actualWeightGrams, 150);
  assert.equal(missingPackagingWeight.chargeableWeightGrams, 150);
});

test("known overweight carts stay blocked even when stored dimensions are missing", async () => {
  const noBoxNeeded = await evaluateCheckoutCartWeight({
    items: [item({
      productId: 86,
      weight: 670,
      dimensions: { length: 27, width: 22, height: 3, unit: "cm" },
    })],
    repository: repository([PEN_BOX]),
    env: ENV,
  });
  assert.equal(noBoxNeeded.allowed, true);
  assert.equal(noBoxNeeded.actualWeightGrams, 737);
  assert.equal(noBoxNeeded.chargeableWeightGrams, 737);
  assert.equal(noBoxNeeded.reason, "");

  const knownOver = await evaluateCheckoutCartWeight({
    items: [item({
      weight: 21000,
      dimensions: null,
    })],
    repository: repository([PEN_BOX]),
    env: ENV,
  });
  assert.equal(knownOver.allowed, false);
  assert.equal(knownOver.reason, CHECKOUT_WEIGHT_LIMIT_EXCEEDED);
  assert.equal(knownOver.chargeableWeightGrams, 21000);
});

test("checkout allowance is used instead of stored packaging empty weight", async () => {
  const estimated = await evaluateCheckoutCartWeight({
    items: [item({ quantity: 2, weight: 100 })],
    repository: repository([{ ...BOX, measurementStatus: "unverified" }]),
    env: ENV,
  });
  // product 200 g + max(10%, 50 g) = 250; volumetric uses stored product dimensions
  assert.equal(estimated.actualWeightGrams, 250);
  assert.equal(estimated.volumetricWeightGrams, 76.8);
  assert.equal(estimated.chargeableWeightGrams, 250);
});

test("parcel splitting and client weight claims cannot bypass the cart limit", async () => {
  const heavy = await evaluateCheckoutCartWeight({
    items: [item({ quantity: 2, weight: 12000 })],
    repository: repository([BOX]),
    env: ENV,
    clientChargeableWeightGrams: 100,
    parcels: [
      { chargeableWeightGrams: 12020 },
      { chargeableWeightGrams: 12020 },
    ],
  });
  assert.equal(heavy.parcelCount, 1);
  assert.equal(heavy.splitBypassAllowed, false);
  assert.equal(heavy.actualWeightGrams, 24000);
  assert.equal(heavy.allowed, false);
  assert.equal(heavy.reason, CHECKOUT_WEIGHT_LIMIT_EXCEEDED);

  const flattened = flattenCheckoutWeightItems([
    {
      itemType: "Bundle",
      quantity: 2,
      bundleItems: [
        item({ productId: 11, quantity: 1, weight: 6000 }),
        item({ productId: 12, quantity: 1, weight: 5000 }),
      ],
    },
  ]);
  assert.equal(flattened.ok, true);
  assert.equal(flattened.items[0].quantity, 2);
  assert.equal(flattened.items[1].quantity, 2);

  assert.throws(
    () => assertCheckoutWeightLimit({ allowed: false, message: CHECKOUT_WEIGHT_LIMIT_MESSAGE, reason: CHECKOUT_WEIGHT_LIMIT_EXCEEDED }),
    /reduce product quantities/
  );
});

test("weight limit keeps checkout shipping gates off and the ₹99 contribution rule", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  const atThreshold = splitConfirmedShippingContribution({ merchandise: "1000.00", shippingCharge: "228.27" });
  assert.equal(atThreshold.customerShipping, "228.27");
  assert.equal(atThreshold.gcContribution, "0.00");
  const above = splitConfirmedShippingContribution({ merchandise: "2000.00", shippingCharge: "228.27" });
  assert.equal(above.customerShipping, "129.27");
  assert.equal(above.gcContribution, "99.00");
});

test("quote, payment and order insert paths enforce the weight limit", () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const commerce = fs.readFileSync(path.join(root, "../services/commerce.service.js"), "utf8");
  const checkout = fs.readFileSync(path.join(root, "../controllers/checkout.controller.js"), "utf8");
  const cart = fs.readFileSync(path.join(root, "../../frontend/src/pages/ConnectedCart.jsx"), "utf8");
  const checkoutPage = fs.readFileSync(path.join(root, "../../frontend/src/pages/ConnectedCheckout.jsx"), "utf8");
  assert.match(commerce, /evaluateCheckoutCartWeight/);
  assert.equal(commerce.includes("resolveServerPackagingAssignment"), false);
  assert.match(commerce, /assertCheckoutWeightLimit\(quote\?\.weightLimit\)/);
  assert.match(checkout, /assertCheckoutWeightLimit\(quote\?\.weightLimit\)/);
  assert.match(checkout, /createCodOrder/);
  assert.match(checkout, /createRazorpayOrder/);
  assert.match(checkout, /previewPaymentEligibility/);
  assert.match(checkout, /previewCheckoutWeight/);
  assert.match(cart, /getCheckoutWeightPreview/);
  assert.match(cart, /reduce product quantities|weightMessage/);
  assert.match(checkoutPage, /weightBlocked/);
  assert.match(checkoutPage, /Place Order/);
});
