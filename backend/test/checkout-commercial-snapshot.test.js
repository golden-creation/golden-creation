import test from "node:test";
import assert from "node:assert/strict";
import { SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE } from "../services/delhivery-production-quote.js";
import {
  CHECKOUT_ORIGIN_PIN,
  assertCheckoutPaymentReconciliation,
  buildPersistedCheckoutSnapshot,
  createMockCheckoutQuoteProvider,
  discardClientShippingClaims,
  readCheckoutQuoteTransport,
  resetCheckoutQuoteTransportForTests,
  resolveCheckoutCommercialShipping,
  resolveCheckoutQuoteTransport,
  serverCheckoutSurfaceMode,
  setCheckoutQuoteTransportForTests,
  verifyCheckoutShippingQuote,
} from "../services/delhivery-checkout-quote.js";
import { applyShippingContribution } from "../services/delhivery-shipping-policy.js";
import { checkoutShippingDecision, resolveCodPinEligibility } from "../services/payment-policy.js";
import { revalidateServerPackagingAssignment } from "../services/packaging-eligibility.js";

const FLAG_ON = {
  DELHIVERY_CHECKOUT_ENABLED: "1",
  DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1",
  DELHIVERY_ENABLED: "0",
  DELHIVERY_ENV: "production",
  DELHIVERY_ORIGIN_PIN: CHECKOUT_ORIGIN_PIN,
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};
const FLAG_OFF = { ...FLAG_ON, DELHIVERY_CHECKOUT_ENABLED: "0" };
const NOW = 1_700_000_000_000;
const CART = [{ productId: 11, variantId: 0, quantity: 1, itemType: "product" }];
const PARCEL = {
  packagingId: "BOX-S",
  measurementVersion: 2,
  packagingWeight: 20,
  packagingWeightUnit: "g",
  packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
  items: [{ quantity: 1, weight: 480, weightUnit: "g" }],
};

const BOX = {
  id: "BOX-S",
  name: "Small verified box",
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
  measurementVersion: 2,
};

function provider(record = SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord, extra = {}) {
  return createMockCheckoutQuoteProvider({
    surface: { prepaidServiceable: true, chargeRecord: record, ...extra },
  });
}

function highCourierRecord() {
  return {
    charge_DL: 127.12,
    gross_amount: 127.12,
    total_amount: 150,
    tax_data: { IGST: 22.88 },
    zone: "C",
    charged_weight: 500,
  };
}

async function quoteSurface(merchandise, record = SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord) {
  return resolveCheckoutCommercialShipping(
    {
      mode: serverCheckoutSurfaceMode("express"),
      destinationPin: "476001",
      merchandiseAfterDiscount: merchandise,
      discountAmount: 0,
      cartItems: CART,
      items: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
      paymentMode: "Full Online",
      shippingFee: 1,
      courierCharge: 1,
    },
    { quoteProvider: provider(record), env: FLAG_ON, now: () => NOW }
  );
}

function asPaymentQuote(commercial, { merchandise, tax = 0, fullCod = false } = {}) {
  const customer = Number(commercial.customerShipping);
  const total = Number((Number(merchandise) + customer + tax).toFixed(2));
  return {
    ...commercial,
    commercialShippingActive: true,
    shippingChargeComponents: commercial.chargeComponents,
    shippingServiceability: commercial.serviceability,
    providerQuotedAt: commercial.providerQuotedAt,
    discountedSubtotal: Number(merchandise),
    taxAmount: tax,
    shippingFee: customer,
    totalAmount: total,
    deliveryMethod: "Standard",
    paymentOptions: {
      fullCod: { enabled: fullCod },
      fullOnline: { amountOnline: total, amountCod: 0 },
    },
  };
}

test("checkout transport is injected and never authorizes a live Delhivery request", () => {
  const idle = resolveCheckoutQuoteTransport({});
  assert.equal(idle.quoteProvider, null);
  assert.equal(idle.fetchImpl, null);
  assert.equal(idle.usesGlobalFetch, false);
  assert.equal(idle.liveRequestAuthorized, false);
  assert.equal(serverCheckoutSurfaceMode("express"), "surface");
  const injected = () => ({ ok: false });
  setCheckoutQuoteTransportForTests({ quoteProvider: injected, env: FLAG_ON });
  try {
    const active = readCheckoutQuoteTransport();
    assert.equal(active.quoteProvider, injected);
    assert.equal(active.liveRequestAuthorized, false);
    assert.equal(active.usesGlobalFetch, false);
  } finally {
    resetCheckoutQuoteTransportForTests();
  }
});

test("flag OFF keeps the flat shipping decision and a legacy snapshot", () => {
  const below = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 999,
    merchandiseAfterDiscount: 999,
    delhiveryCheckoutEnabled: false,
  });
  const above = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 1000,
    merchandiseAfterDiscount: 1000,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(below.fee, 99);
  assert.equal(below.shippingQuoteRequired, false);
  assert.equal(above.fee, 0);
  const snapshot = buildPersistedCheckoutSnapshot(
    { deliveryMethod: "Standard", shippingRule: { charge: 99 }, commercialShippingActive: false },
    { paymentMethod: "Full Online", amountOnline: 1098, amountCod: 0 }
  );
  assert.equal(snapshot.shippingSnapshot, undefined);
  assert.equal(snapshot.paymentOption, "Full Online");
  assert.equal(snapshot.amountOnline, 1098);
  assert.deepEqual(
    assertCheckoutPaymentReconciliation(
      { deliveryMethod: "Standard", shippingFee: 99, totalAmount: 1098 },
      { paymentMethod: "Full Online" },
      FLAG_OFF
    ),
    { ok: true, reason: "legacy_flat" }
  );
});

test("verified Surface quote ignores a client Express mode and forged fee", async () => {
  const quoted = await quoteSurface(1500);
  assert.equal(quoted.ok, true);
  assert.equal(quoted.mode, "surface");
  assert.equal(quoted.originPin, "122011");
  assert.equal(quoted.destinationPin, "476001");
  assert.equal(quoted.providerTotal, "42.74");
  assert.equal(quoted.chargeComponents.gst, "6.52");
  assert.equal(quoted.chargeComponents.dph, "1.22");
  assert.equal(quoted.chargeComponents.peak, "2.00");
  assert.equal(quoted.gcContribution, "42.74");
  assert.equal(quoted.customerShipping, "0.00");
  assert.equal(quoted.serviceability.prepaid, true);
  assert.equal(quoted.serviceability.provider, "delhivery");
  assert.equal(quoted.booksShipment, false);
  const again = await quoteSurface(1500);
  assert.equal(again.shippingFingerprint, quoted.shippingFingerprint);
});

test("missing provider, measurements, PIN, tax, and expiry fail closed", async () => {
  const missing = await resolveCheckoutCommercialShipping(
    { mode: "surface", destinationPin: "476001", merchandiseAfterDiscount: 1500, parcel: PARCEL, chargeableWeightGrams: 500 },
    { env: FLAG_ON, now: () => NOW }
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "quote_provider_required");

  const unmeasured = await resolveCheckoutCommercialShipping(
    { mode: "surface", destinationPin: "476001", merchandiseAfterDiscount: 1500, parcel: {} },
    { quoteProvider: provider(), env: FLAG_ON, now: () => NOW }
  );
  assert.equal(unmeasured.ok, false);
  assert.equal(unmeasured.shippingStatus, "pending_measurement");

  const badPin = await resolveCheckoutCommercialShipping(
    { mode: "surface", destinationPin: "12", merchandiseAfterDiscount: 1500, parcel: PARCEL, chargeableWeightGrams: 500 },
    { quoteProvider: provider(), env: FLAG_ON, now: () => NOW }
  );
  assert.equal(badPin.ok, false);
  assert.equal(badPin.shippingStatus, "unserviceable");

  const inconsistent = await resolveCheckoutCommercialShipping(
    { mode: "surface", destinationPin: "476001", merchandiseAfterDiscount: 1500, parcel: PARCEL, chargeableWeightGrams: 500 },
    {
      quoteProvider: provider({ ...SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord, total_amount: 10 }),
      env: FLAG_ON,
      now: () => NOW,
    }
  );
  assert.equal(inconsistent.ok, false);

  const fresh = await quoteSurface(1500);
  const expired = verifyCheckoutShippingQuote(
    { ...fresh, deliveryMethod: "Standard", shippingVerified: true, shippingQuoteRequired: false },
    { cartItems: CART, merchandise: "1500.00", discountAmount: "0.00", destinationPin: "476001" },
    FLAG_ON,
    NOW + 16 * 60 * 1000
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, "expired_quote");
});

test("approved customer shipping uses the confirmed contribution split", async () => {
  const below = await quoteSurface(999);
  const at = await quoteSurface(1000);
  assert.equal(below.customerShipping, "42.74");
  assert.equal(below.gcContribution, "0.00");
  assert.equal(at.customerShipping, "42.74");
  assert.equal(at.gcContribution, "0.00");

  const highBelow = applyShippingContribution({ merchandise: "999.00", courierCharge: "150.00" });
  const highAt = applyShippingContribution({ merchandise: "1000.00", courierCharge: "150.00" });
  const highAbove = applyShippingContribution({ merchandise: "1000.01", courierCharge: "150.00" });
  assert.equal(highBelow.customerShipping, "150.00");
  assert.equal(highBelow.gcContribution, "0.00");
  assert.equal(highAt.customerShipping, "150.00");
  assert.equal(highAt.gcContribution, "0.00");
  assert.equal(highAbove.customerShipping, "51.00");
  assert.equal(highAbove.gcContribution, "99.00");

  const priced = await quoteSurface(999, highCourierRecord());
  assert.equal(priced.customerShipping, "150.00");
  assert.equal(priced.chargeComponents.gst, "22.88");
  const payment = asPaymentQuote(priced, { merchandise: 999, tax: 10 });
  assert.equal(payment.totalAmount, 1159); // 999 + 150 + 10
  assert.equal(
    assertCheckoutPaymentReconciliation(payment, { paymentMethod: "Full Online", amountOnline: 1159 }, FLAG_ON).ok,
    true
  );
  const doubled = { ...payment, totalAmount: Number((payment.totalAmount + Number(payment.chargeComponents.gst)).toFixed(2)) };
  assert.throws(() => assertCheckoutPaymentReconciliation(doubled, { paymentMethod: "Full Online" }, FLAG_ON), /verified/i);
});

test("forged customer shipping and a client snapshot cannot pass payment revalidation", async () => {
  const stripped = discardClientShippingClaims({
    shippingFee: 1,
    courierCharge: 1,
    customerShipping: 1,
    quoteSnapshot: { courierTotal: 1 },
    shippingMode: "express",
    customer: { zipCode: "476001", shippingFee: 5 },
  });
  assert.equal(stripped.shippingFee, undefined);
  assert.equal(stripped.shippingMode, undefined);
  assert.equal(stripped.customer.zipCode, "476001");
  assert.equal(stripped.customer.shippingFee, undefined);

  const quoted = asPaymentQuote(await quoteSurface(1500), { merchandise: 1500, tax: 0 });
  const forged = { ...quoted, customerShipping: "1.00", shippingFee: 1, totalAmount: 1501 };
  assert.throws(
    () => assertCheckoutPaymentReconciliation(forged, { paymentMethod: "Full Online", amountOnline: 1501 }, FLAG_ON),
    (error) => error.code === "CONTRIBUTION_MISMATCH" || error.code === "CUSTOMER_SHIPPING_POLICY_MISMATCH" || error.code === "CONTRIBUTION_POLICY_MISMATCH"
  );
  assert.throws(
    () => assertCheckoutPaymentReconciliation(quoted, { paymentMethod: "Full Online", clientSnapshot: { total: 1 } }, FLAG_ON),
    (error) => error.code === "CLIENT_SNAPSHOT_REJECTED"
  );
  assert.throws(
    () => assertCheckoutPaymentReconciliation(quoted, { paymentMethod: "Full Online", amountOnline: 1 }, FLAG_ON),
    (error) => error.code === "PAYMENT_AMOUNT_MISMATCH"
  );
});

test("COD stays on the owner allowlist and Porter stays separate", () => {
  const outside = resolveCodPinEligibility({
    pin: "476001",
    eligiblePins: ["110001"],
    providerServiceability: { cod: true, prepaid: true },
  });
  assert.equal(outside.pinEligible, false);
  assert.equal(outside.providerServiceabilityIgnored, true);
  const inside = resolveCodPinEligibility({ pin: "110001", eligiblePins: ["110001"] });
  assert.equal(inside.pinEligible, true);
  const codQuote = asPaymentQuote(
    {
      ok: true,
      mode: "surface",
      originPin: "122011",
      destinationPin: "110001",
      customerShipping: "0.00",
      gcContribution: "42.74",
      courierCharge: "42.74",
      shippingFee: 0,
      shippingVerified: true,
      shippingQuoteRequired: false,
      chargeComponents: { gst: "6.52" },
    },
    { merchandise: 1500, tax: 0, fullCod: false }
  );
  assert.throws(
    () => assertCheckoutPaymentReconciliation(codQuote, { paymentMethod: "Full COD", clientCodAllowed: true }, FLAG_ON),
    (error) => error.code === "COD_ALLOWLIST_REQUIRED"
  );
  assert.equal(
    assertCheckoutPaymentReconciliation({ deliveryMethod: "Porter", shippingFee: 0 }, { paymentMethod: "Full Online" }, FLAG_ON).reason,
    "porter"
  );
});

test("snapshot stores the verified Surface fields and keeps legacy keys", async () => {
  const payment = asPaymentQuote(await quoteSurface(1500), { merchandise: 1500, tax: 0 });
  const snapshot = buildPersistedCheckoutSnapshot(payment, {
    paymentMethod: "Full Online",
    amountOnline: payment.totalAmount,
    amountCod: 0,
  });
  assert.equal(snapshot.paymentOption, "Full Online");
  assert.equal(snapshot.deliveryMethod, "Standard");
  assert.equal(snapshot.amountOnline, payment.totalAmount);
  assert.equal(snapshot.shippingSnapshot.provider, "delhivery");
  assert.equal(snapshot.shippingSnapshot.mode, "surface");
  assert.equal(snapshot.shippingSnapshot.originPin, "122011");
  assert.equal(snapshot.shippingSnapshot.destinationPin, "476001");
  assert.equal(snapshot.shippingSnapshot.packagingId, "BOX-S");
  assert.equal(snapshot.shippingSnapshot.measurementVersion, 2);
  assert.equal(snapshot.shippingSnapshot.courierTotal, "42.74");
  assert.equal(snapshot.shippingSnapshot.chargeComponents.gst, "6.52");
  assert.equal(snapshot.shippingSnapshot.gcContribution, "42.74");
  assert.equal(snapshot.shippingSnapshot.customerShipping, "0.00");
  assert.equal(snapshot.shippingSnapshot.fingerprint, payment.shippingFingerprint);
  assert.ok(snapshot.shippingSnapshot.quotedAt);
  assert.ok(snapshot.shippingSnapshot.expiresAt);
  assert.equal(snapshot.shippingSnapshot.serviceability.prepaid, true);
  assert.equal(snapshot.shippingSnapshot.reconciliation.grandTotal, 1500);
  assert.equal(snapshot.shippingSnapshot.reconciliation.courierTaxIncludedInCourierTotal, true);
  assert.equal(snapshot.shippingSnapshot.reconciliation.codHandlingIncludedInCourierTotal, true);
  assert.equal(snapshot.shippingSnapshot.contributionIncludesCodHandlingAndGst, true);
  assert.equal(snapshot.shippingSnapshot.booksShipment, false);
});

test("inactive and stale packaging fail payment revalidation without a database", async () => {
  const items = [{
    productId: 11,
    variantId: null,
    itemType: "product",
    quantity: 1,
    weight: 480,
    weightUnit: "g",
    dimensions: { length: 8, width: 6, height: 4, unit: "cm" },
  }];
  const repository = {
    async listAllPackaging() {
      return [{ ...BOX, status: "inactive" }];
    },
  };
  const inactive = await revalidateServerPackagingAssignment({ items, repository, expectedPackagingId: "BOX-S", expectedMeasurementVersion: 2 });
  assert.equal(inactive.ok, false);
  assert.equal(inactive.reason, "packaging_inactive");

  const staleRepository = {
    async listAllPackaging() {
      return [{ ...BOX, status: "active", measurementStatus: "verified", measurementVersion: 3 }];
    },
  };
  const stale = await revalidateServerPackagingAssignment({
    items,
    repository: staleRepository,
    expectedPackagingId: "BOX-S",
    expectedMeasurementVersion: 2,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "packaging_version_stale");

  const unverifiedRepository = {
    async listAllPackaging() {
      return [{ ...BOX, measurementStatus: "unverified" }];
    },
  };
  const unverified = await revalidateServerPackagingAssignment({ items, repository: unverifiedRepository });
  assert.equal(unverified.ok, true);
  assert.equal(unverified.packagingId, "BOX-S");
});
