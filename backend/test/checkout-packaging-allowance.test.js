import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCheckoutParcelFromCatalog } from "../services/checkout-parcel.js";
import { normalizePackagingDefinition } from "../services/packaging-master.js";
import {
  compareCheckoutPackagingEstimate,
  computePackagingAllowanceGrams,
  DEFAULT_PACKAGING_ALLOWANCE_MINIMUM_GRAMS,
  DEFAULT_PACKAGING_ALLOWANCE_PERCENT,
  readPackagingAllowanceSettings,
  resolveCheckoutPackagingWeight,
  validatePackagingAllowanceSettings,
} from "../services/checkout-packaging-allowance.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  splitConfirmedShippingContribution,
} from "../services/delhivery-shipping-policy.js";
import { MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS } from "../services/checkout-weight-limit.js";

const ENV = {
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};

const PEN_BOX = normalizePackagingDefinition({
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
}).packaging;

const MAILERS = normalizePackagingDefinition({
  id: "MAIL-S",
  name: "Kraft mailer",
  innerLength: 22,
  innerWidth: 16,
  innerHeight: 3,
  outerLength: 24,
  outerWidth: 18,
  outerHeight: 4,
  emptyWeight: 28,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "unverified",
  measurementVersion: 1,
}).packaging;

const VERIFIED_SHIPPER = normalizePackagingDefinition({
  id: "SHIP-M",
  name: "Verified shipper",
  innerLength: 30,
  innerWidth: 20,
  innerHeight: 12,
  outerLength: 32,
  outerWidth: 22,
  outerHeight: 14,
  emptyWeight: 180,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "verified",
  measurementVersion: 2,
}).packaging;

test("default allowance is 10 percent of product weight with a 50 gram minimum", () => {
  assert.equal(DEFAULT_PACKAGING_ALLOWANCE_PERCENT, 10);
  assert.equal(DEFAULT_PACKAGING_ALLOWANCE_MINIMUM_GRAMS, 50);
  assert.deepEqual(readPackagingAllowanceSettings({}), { percent: 10, minimumGrams: 50 });
  assert.deepEqual(
    readPackagingAllowanceSettings({ packaging_allowance_percent: "12.50", packaging_allowance_minimum_grams: "40.000" }),
    { percent: 12.5, minimumGrams: 40 }
  );
  assert.equal(computePackagingAllowanceGrams(20), 50);
  assert.equal(computePackagingAllowanceGrams(200), 50);
  assert.equal(computePackagingAllowanceGrams(600), 60);
  assert.equal(computePackagingAllowanceGrams(2000), 200);
  assert.equal(computePackagingAllowanceGrams(40, { percent: 20, minimumGrams: 30 }), 30);
  assert.equal(validatePackagingAllowanceSettings({ percent: 10, minimumGrams: 50 }).ok, true);
  assert.equal(validatePackagingAllowanceSettings({ percent: 101, minimumGrams: 50 }).ok, false);
  assert.equal(validatePackagingAllowanceSettings({ percent: 10, minimumGrams: 0 }).ok, false);
});

test("verified measured packaging weight replaces the allowance and is not double-counted", () => {
  const verified = resolveCheckoutPackagingWeight({
    productWeightGrams: 400,
    packaging: { emptyWeight: 180, weightUnit: "g", measurementStatus: "verified" },
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.source, "verified_measured");
  assert.equal(verified.packagingWeightGrams, 180);
  assert.equal(verified.allowanceGrams, 50);
  assert.equal(verified.doubleCounted, false);
  assert.notEqual(verified.packagingWeightGrams, 180 + 50);

  const unverified = resolveCheckoutPackagingWeight({
    productWeightGrams: 400,
    packaging: { emptyWeight: 180, weightUnit: "g", measurementStatus: "unverified" },
  });
  assert.equal(unverified.source, "allowance");
  assert.equal(unverified.packagingWeightGrams, 50);
  assert.equal(unverified.doubleCounted, false);
});

test("quantity is included in total product weight before the allowance", () => {
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 4260, quantity: 3, weight: 20, weightUnit: "g", dimensions: { length: 14, breadth: 1, height: 1, unit: "cm" } }],
    packagingId: "PEN-BOX-001",
    packagingCatalog: [PEN_BOX],
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.productWeightGrams, 60);
  assert.equal(parcel.packagingWeightSource, "allowance");
  assert.equal(parcel.actualWeightGrams, 110);
  assert.equal(parcel.parcel.packedDimensions.length, 20);
  assert.equal(parcel.parcel.packedDimensions.width, 6);
  assert.equal(parcel.parcel.packedDimensions.height, 4);
  assert.equal(parcel.volumetricWeightGrams, 96);
  assert.equal(parcel.chargeableWeightGrams, 110);
});

test("checkout quotes use the greater of estimated packed weight and volumetric weight", () => {
  const light = buildCheckoutParcelFromCatalog({
    items: [{ productId: 4260, quantity: 1, weight: 20, weightUnit: "g", dimensions: { length: 14, breadth: 1, height: 1, unit: "cm" } }],
    packagingId: "PEN-BOX-001",
    packagingCatalog: [PEN_BOX],
    env: ENV,
  });
  assert.equal(light.actualWeightGrams, 70);
  assert.equal(light.volumetricWeightGrams, 96);
  assert.equal(light.chargeableWeightGrams, 96);

  const heavy = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 1, weight: 800, weightUnit: "g", dimensions: { length: 20, width: 14, height: 2, unit: "cm" } }],
    packagingId: "MAIL-S",
    packagingCatalog: [MAILERS],
    env: ENV,
  });
  assert.equal(heavy.actualWeightGrams, 880);
  assert.equal(heavy.volumetricWeightGrams, 345.6);
  assert.equal(heavy.chargeableWeightGrams, 880);
});

test("verified packaging keeps measured empty weight for the checkout quote", () => {
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 2, quantity: 2, weight: 250, weightUnit: "g", dimensions: { length: 12, width: 8, height: 4, unit: "cm" } }],
    packagingId: "SHIP-M",
    packagingCatalog: [VERIFIED_SHIPPER],
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.packagingWeightSource, "verified_measured");
  assert.equal(parcel.actualWeightGrams, 680);
  assert.equal(parcel.volumetricWeightGrams, 1971.2);
  assert.equal(parcel.chargeableWeightGrams, 1972);
});

test("realistic unverified packaging identifies underestimation before live checkout", () => {
  const pen = compareCheckoutPackagingEstimate({
    productWeightGrams: 20,
    packaging: PEN_BOX,
  });
  assert.equal(pen.source, "allowance");
  assert.equal(pen.estimatedPackedWeightGrams, 70);
  assert.equal(pen.measuredPackedWeightGrams, 2170);
  assert.equal(pen.underestimated, true);
  assert.equal(pen.shortfallGrams, 2100);

  const mailer = compareCheckoutPackagingEstimate({
    productWeightGrams: 180,
    packaging: MAILERS,
  });
  assert.equal(mailer.estimatedPackedWeightGrams, 230);
  assert.equal(mailer.measuredPackedWeightGrams, 208);
  assert.equal(mailer.underestimated, false);

  const verifiedPen = compareCheckoutPackagingEstimate({
    productWeightGrams: 20,
    packaging: { ...PEN_BOX, measurementStatus: "verified" },
  });
  assert.equal(verifiedPen.source, "verified_measured");
  assert.equal(verifiedPen.estimatedPackedWeightGrams, 2170);
  assert.equal(verifiedPen.underestimated, false);
});

test("custom Shipping Settings allowance is used when packaging is not verified", () => {
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 3, quantity: 1, weight: 400, weightUnit: "g", dimensions: { length: 10, width: 8, height: 3, unit: "cm" } }],
    packagingId: "MAIL-S",
    packagingCatalog: [MAILERS],
    env: ENV,
    packagingAllowance: { percent: 20, minimumGrams: 40 },
  });
  assert.equal(parcel.packagingWeightSource, "allowance");
  assert.equal(parcel.actualWeightGrams, 480);
});

test("20 kg restriction, 99 contribution and Order Detail packed measurements stay in place", () => {
  assert.equal(MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS, 20000);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  const below = splitConfirmedShippingContribution({ merchandise: "999.00", shippingCharge: "228.27" });
  assert.equal(below.customerShipping, "228.27");
  assert.equal(below.gcContribution, "0.00");
  const atThreshold = splitConfirmedShippingContribution({ merchandise: "1000.00", shippingCharge: "228.27" });
  assert.equal(atThreshold.customerShipping, "228.27");
  assert.equal(atThreshold.gcContribution, "0.00");
  const above = splitConfirmedShippingContribution({ merchandise: "2000.00", shippingCharge: "228.27" });
  assert.equal(above.customerShipping, "129.27");
  assert.equal(above.gcContribution, "99.00");

  const root = path.dirname(fileURLToPath(import.meta.url));
  const orderDetail = fs.readFileSync(path.join(root, "../../saas-panel/src/pages/OrderDetail.jsx"), "utf8");
  const shippingSettings = fs.readFileSync(path.join(root, "../../saas-panel/src/pages/ShippingManagement.jsx"), "utf8");
  const adminRoutes = fs.readFileSync(path.join(root, "../routes/admin.routes.js"), "utf8");
  const commerce = fs.readFileSync(path.join(root, "../services/commerce.service.js"), "utf8");
  const packingController = fs.readFileSync(path.join(root, "../controllers/delhivery-admin.controller.js"), "utf8");
  assert.match(orderDetail, /packedWeightGrams/);
  assert.match(orderDetail, /previewDelhiveryBooking/);
  assert.equal(orderDetail.includes("checkout-packaging-allowance"), false);
  assert.equal(packingController.includes("resolveCheckoutPackagingWeight"), false);
  assert.match(shippingSettings, /Checkout packaging allowance/);
  assert.match(shippingSettings, /PackagingMasterPanel mode="settings"/);
  assert.equal(shippingSettings.includes("Verify measurements"), false);
  assert.match(adminRoutes, /\/shipping\/packaging-allowance/);
  assert.match(commerce, /readPackagingAllowanceSettings/);
  assert.match(commerce, /packagingAllowance/);
  assert.equal(commerce.includes("resolveServerPackagingAssignment"), false);
  assert.match(orderDetail, /actual packed weight/);
  assert.match(orderDetail, /saveOrderPacking/);
  assert.match(orderDetail, /bookDelhiveryShipment/);
  assert.match(orderDetail, /downloadDelhiveryLabel/);
  assert.match(shippingSettings, /Checkout quotes no longer require a box assignment/);
  const management = fs.readFileSync(path.join(root, "../../saas-panel/src/pages/DelhiveryManagement.jsx"), "utf8");
  assert.match(management, /saveDelhiveryManifest/);
  assert.match(management, /submitDelhiveryPickup/);
  assert.match(management, /Save packing/);

  const migration = fs.readFileSync(path.join(root, "../scripts/packaging-allowance-migration.sql"), "utf8");
  const executable = migration
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.match(executable, /ADD COLUMN packaging_allowance_percent DECIMAL\(5,2\) NOT NULL DEFAULT 10\.00/);
  assert.match(executable, /ADD COLUMN packaging_allowance_minimum_grams DECIMAL\(10,3\) NOT NULL DEFAULT 50\.000/);
  assert.equal(/ADD COLUMN IF NOT EXISTS/i.test(executable), false);
  assert.equal(/\bUPDATE\s+orders\b/i.test(executable), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(executable), false);
  assert.equal(/\bALTER TABLE orders\b/i.test(executable), false);
  assert.match(executable, /TABLE_NAME = 'payment_settings'/);
});
