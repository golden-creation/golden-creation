/**
 * Step 350A — source-only / injected-mock tests for Packaging Master repository
 * and server-owned eligibility. Does not open MySQL/MariaDB connections.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  extractCartPackagingScopes,
  resolveServerPackagingAssignment,
  revalidateServerPackagingAssignment,
} from "../services/packaging-eligibility.js";
import {
  createMysqlPackagingRepository,
  createUnavailablePackagingRepository,
  mapPackagingRow,
} from "../services/packaging-master-repository.js";
import { PENDING_MEASUREMENT } from "../services/checkout-parcel.js";
import { assertCheckoutShippingPaymentAllowed } from "../services/delhivery-shipping-policy.js";

const VERIFIED = {
  id: "BOX-S",
  name: "Small verified",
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
  rowVersion: 1,
};

const INACTIVE = { ...VERIFIED, id: "BOX-INACT", status: "inactive" };
const UNVERIFIED = { ...VERIFIED, id: "BOX-UNVER", measurementStatus: "unverified" };
const MEASURED = {
  productId: 9101,
  quantity: 1,
  weight: 100,
  weightUnit: "g",
  dimensions: { length: 8, width: 6, height: 4, unit: "cm" },
  itemType: "Product",
};

function createMockRepository({
  packaging = { "BOX-S": VERIFIED },
  eligibility = [],
  unavailable = false,
} = {}) {
  if (unavailable) return createUnavailablePackagingRepository("mock");

  return {
    async getPackagingById(id) {
      return packaging[String(id || "").toUpperCase()] || null;
    },
    async listActiveVerifiedPackaging() {
      return Object.values(packaging).filter(
        (row) => row.status === "active" && row.measurementStatus === "verified"
      );
    },
    async listAllPackaging() {
      return Object.values(packaging);
    },
    async getMeasurementVersion(id) {
      return (await this.getPackagingById(id))?.measurementVersion ?? null;
    },
    async listEligibilityForSku(productId, variantId = null) {
      return eligibility.filter((row) => {
        if (row.productId !== Number(productId) || row.status !== "active") return false;
        if (variantId == null || variantId === "") return row.variantId == null;
        return row.variantId === Number(variantId) || row.variantId == null;
      });
    },
    async getDefaultEligibility(productId, variantId = null) {
      const rows = await this.listEligibilityForSku(productId, variantId);
      const vid = variantId == null || variantId === "" ? null : Number(variantId);
      if (vid != null) {
        const hit = rows.find((row) => row.variantId === vid && row.isDefault);
        if (hit) return hit;
      }
      return rows.find((row) => row.variantId == null && row.isDefault) || null;
    },
    async listMeasurementHistory() {
      return [];
    },
    async listAuditLog() {
      return [];
    },
  };
}

test("mapPackagingRow maps snake_case MySQL rows", () => {
  const mapped = mapPackagingRow({
    id: "box-s",
    name: "Small",
    outer_length: "20.000",
    outer_width: "15",
    outer_height: 10,
    empty_weight: 20,
    dimension_unit: "cm",
    weight_unit: "g",
    status: "active",
    measurement_status: "verified",
    measurement_version: 2,
    row_version: 3,
  });
  assert.equal(mapped.id, "BOX-S");
  assert.equal(mapped.outerLength, 20);
  assert.equal(mapped.measurementVersion, 2);
  assert.equal(mapped.measurementStatus, "verified");
});

test("automatic selection succeeds for a measured product without a manual assignment", async () => {
  const repository = createMockRepository({ eligibility: [] });
  const result = await resolveServerPackagingAssignment({
    items: [MEASURED],
    repository,
    customerPackagingId: "HACK-BOX",
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");
  assert.equal(result.measurementVersion, 1);
});

test("missing measurements, inactive packaging and missing packaging fail closed", async () => {
  const missing = await resolveServerPackagingAssignment({
    items: [{ productId: 9101, itemType: "Product", quantity: 1 }],
    repository: createMockRepository({ eligibility: [] }),
  });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /weight_missing_or_invalid|dimensions_missing|quantity_invalid/);

  const inactiveElig = await resolveServerPackagingAssignment({
    items: [{ ...MEASURED, productId: 1 }],
    repository: createMockRepository({
      packaging: { "BOX-INACT": INACTIVE },
    }),
  });
  assert.equal(inactiveElig.ok, false);
  assert.equal(inactiveElig.reason, "packaging_inactive");

  const unverified = await resolveServerPackagingAssignment({
    items: [{ ...MEASURED, productId: 1 }],
    repository: createMockRepository({
      packaging: { "BOX-UNVER": UNVERIFIED },
    }),
  });
  assert.equal(unverified.ok, true);
  assert.equal(unverified.packagingId, "BOX-UNVER");
});

test("automatic selection does not require a variant packaging assignment", async () => {
  const repository = createMockRepository({
    packaging: {
      "BOX-S": VERIFIED,
      "BOX-V": { ...VERIFIED, id: "BOX-V", measurementVersion: 4, innerLength: 30, innerWidth: 20, innerHeight: 12 },
    },
  });
  const result = await resolveServerPackagingAssignment({
    items: [{
      ...MEASURED,
      productId: 7,
      variantId: 77,
      variantWeight: 100,
      variantWeightUnit: "g",
      variantDimensions: { length: 8, width: 6, height: 4, unit: "cm" },
    }],
    repository,
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");
  assert.equal(result.measurementVersion, 1);
});

test("forged customer packagingId is ignored", async () => {
  const repository = createMockRepository({
    packaging: {
      "BOX-S": VERIFIED,
      "HACK": { ...VERIFIED, id: "HACK", emptyWeight: 1, outerLength: 1, outerWidth: 1, outerHeight: 1, innerLength: 1, innerWidth: 1, innerHeight: 1 },
    },
  });
  const result = await resolveServerPackagingAssignment({
    items: [{ ...MEASURED, productId: 1 }],
    repository,
    customerPackagingId: "HACK",
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");
  assert.notEqual(result.packagingId, "HACK");
});

test("multi-item cart selects one suitable common box without manual assignment", async () => {
  const repository = createMockRepository({
    packaging: {
      "BOX-S": VERIFIED,
      "BOX-L": {
        ...VERIFIED,
        id: "BOX-L",
        innerLength: 30,
        innerWidth: 20,
        innerHeight: 12,
        outerLength: 32,
        outerWidth: 22,
        outerHeight: 14,
        measurementVersion: 1,
      },
    },
  });
  const result = await resolveServerPackagingAssignment({
    items: [
      { ...MEASURED, productId: 1 },
      { ...MEASURED, productId: 2, dimensions: { length: 10, width: 8, height: 5, unit: "cm" } },
    ],
    repository,
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");

  const oversized = await resolveServerPackagingAssignment({
    items: [
      { ...MEASURED, productId: 1 },
      { ...MEASURED, productId: 2, dimensions: { length: 22, width: 8, height: 5, unit: "cm" } },
    ],
    repository,
  });
  assert.equal(oversized.ok, true);
  assert.equal(oversized.packagingId, "BOX-L");
});

test("bundles fail closed without inventing a box", async () => {
  const scopes = extractCartPackagingScopes([{ itemType: "Bundle", bundleId: 9, quantity: 1 }]);
  assert.equal(scopes.ok, false);
  assert.equal(scopes.reason, "bundle_packaging_unassigned");

  const result = await resolveServerPackagingAssignment({
    items: [{ itemType: "Bundle", bundleId: 9, quantity: 1 }],
    repository: createMockRepository({
      eligibility: [
        { productId: 1, variantId: null, packagingId: "BOX-S", isDefault: true, status: "active" },
      ],
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "bundle_packaging_unassigned");
});

test("stale measurement version fails payment revalidation", async () => {
  const repository = createMockRepository({
    packaging: { "BOX-S": { ...VERIFIED, measurementVersion: 2 } },
    eligibility: [
      { productId: 1, variantId: null, packagingId: "BOX-S", isDefault: true, status: "active" },
    ],
  });
  const check = await revalidateServerPackagingAssignment({
    items: [{ ...MEASURED, productId: 1 }],
    repository,
    expectedPackagingId: "BOX-S",
    expectedMeasurementVersion: 1,
  });
  assert.equal(check.ok, false);
  assert.equal(check.reason, "packaging_version_stale");
});

test("database unavailable fails closed with no JSON fallback", async () => {
  const result = await resolveServerPackagingAssignment({
    items: [{ ...MEASURED, productId: 1 }],
    repository: createUnavailablePackagingRepository(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "packaging_repository_unavailable");
  assert.equal(result.packaging, null);
});

test("mysql repository requires injectable query and surfaces unavailable errors", async () => {
  assert.throws(() => createMysqlPackagingRepository({}), /injectable query/);
  const repo = createMysqlPackagingRepository({
    query: async () => {
      throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
    },
  });
  await assert.rejects(() => repo.getPackagingById("BOX-S"), (error) => {
    assert.equal(error.code, "PACKAGING_REPOSITORY_UNAVAILABLE");
    return true;
  });
});

test("checkout payment stays blocked without a suitable packaging selection", () => {
  assert.throws(
    () =>
      assertCheckoutShippingPaymentAllowed(
        {
          deliveryMethod: "Standard",
          shippingQuoteRequired: true,
          shippingVerified: false,
          shippingStatus: PENDING_MEASUREMENT,
        },
        { DELHIVERY_CHECKOUT_ENABLED: "1", DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1" }
      ),
    (error) => error.code === "SHIPPING_QUOTE_REQUIRED"
  );
});

test("mysql repository read SQL targets packaging tables only", async () => {
  const statements = [];
  const repo = createMysqlPackagingRepository({
    query: async (sql, params) => {
      statements.push({ sql, params });
      if (/FROM packaging_master/i.test(sql) && /WHERE id =/i.test(sql)) {
        return [
          {
            id: "BOX-S",
            name: "Small",
            outer_length: 20,
            outer_width: 15,
            outer_height: 10,
            empty_weight: 20,
            dimension_unit: "cm",
            weight_unit: "g",
            status: "active",
            measurement_status: "verified",
            measurement_version: 1,
            row_version: 1,
          },
        ];
      }
      if (/FROM packaging_sku_eligibility/i.test(sql)) {
        return [
          {
            id: 1,
            product_id: 1,
            variant_id: null,
            packaging_id: "BOX-S",
            is_default: 1,
            status: "active",
          },
        ];
      }
      return [];
    },
  });
  const packaging = await repo.getPackagingById("box-s");
  assert.equal(packaging.id, "BOX-S");
  const elig = await repo.getDefaultEligibility(1, null);
  assert.equal(elig.packagingId, "BOX-S");
  assert.ok(statements.every((row) => /packaging_/i.test(row.sql)));
  assert.ok(statements.every((row) => !/\b(INSERT|UPDATE|DELETE|DROP)\b/i.test(row.sql)));
});
