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

test("verified packaging lookup succeeds for approved single SKU", async () => {
  const repository = createMockRepository({
    eligibility: [
      { productId: 9101, variantId: null, packagingId: "BOX-S", isDefault: true, status: "active" },
    ],
  });
  const result = await resolveServerPackagingAssignment({
    items: [{ productId: 9101, quantity: 1, weight: 100, weightUnit: "g", itemType: "Product" }],
    repository,
    customerPackagingId: "HACK-BOX",
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");
  assert.equal(result.measurementVersion, 1);
});

test("missing inactive and unverified packaging fail closed", async () => {
  const missing = await resolveServerPackagingAssignment({
    items: [{ productId: 9101, itemType: "Product" }],
    repository: createMockRepository({ eligibility: [] }),
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "packaging_eligibility_missing");

  const inactiveElig = await resolveServerPackagingAssignment({
    items: [{ productId: 1, itemType: "Product" }],
    repository: createMockRepository({
      packaging: { "BOX-INACT": INACTIVE },
      eligibility: [
        { productId: 1, variantId: null, packagingId: "BOX-INACT", isDefault: true, status: "active" },
      ],
    }),
  });
  assert.equal(inactiveElig.ok, false);
  assert.equal(inactiveElig.reason, "packaging_inactive");

  const unverified = await resolveServerPackagingAssignment({
    items: [{ productId: 1, itemType: "Product" }],
    repository: createMockRepository({
      packaging: { "BOX-UNVER": UNVERIFIED },
      eligibility: [
        { productId: 1, variantId: null, packagingId: "BOX-UNVER", isDefault: true, status: "active" },
      ],
    }),
  });
  assert.equal(unverified.ok, false);
  assert.match(unverified.reason, /unverified|incomplete|packaging_/);
});

test("product and variant eligibility prefer variant default", async () => {
  const repository = createMockRepository({
    packaging: {
      "BOX-S": VERIFIED,
      "BOX-V": { ...VERIFIED, id: "BOX-V", measurementVersion: 4 },
    },
    eligibility: [
      { productId: 7, variantId: null, packagingId: "BOX-S", isDefault: true, status: "active" },
      { productId: 7, variantId: 77, packagingId: "BOX-V", isDefault: true, status: "active" },
    ],
  });
  const result = await resolveServerPackagingAssignment({
    items: [{ productId: 7, variantId: 77, itemType: "Product" }],
    repository,
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-V");
  assert.equal(result.measurementVersion, 4);
});

test("forged customer packagingId is ignored", async () => {
  const repository = createMockRepository({
    packaging: {
      "BOX-S": VERIFIED,
      "HACK": { ...VERIFIED, id: "HACK", emptyWeight: 1, outerLength: 1, outerWidth: 1, outerHeight: 1 },
    },
    eligibility: [
      { productId: 1, variantId: null, packagingId: "BOX-S", isDefault: true, status: "active" },
    ],
  });
  const result = await resolveServerPackagingAssignment({
    items: [{ productId: 1, itemType: "Product" }],
    repository,
    customerPackagingId: "HACK",
  });
  assert.equal(result.ok, true);
  assert.equal(result.packagingId, "BOX-S");
  assert.notEqual(result.packagingId, "HACK");
});

test("multi-item cart with conflicting packaging assignments fails closed", async () => {
  const repository = createMockRepository({
    packaging: {
      "BOX-S": VERIFIED,
      "BOX-L": { ...VERIFIED, id: "BOX-L", measurementVersion: 1 },
    },
    eligibility: [
      { productId: 1, variantId: null, packagingId: "BOX-S", isDefault: true, status: "active" },
      { productId: 2, variantId: null, packagingId: "BOX-L", isDefault: true, status: "active" },
    ],
  });
  const result = await resolveServerPackagingAssignment({
    items: [
      { productId: 1, itemType: "Product" },
      { productId: 2, itemType: "Product" },
    ],
    repository,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "packaging_multi_assignment");
  assert.equal(result.status, PENDING_MEASUREMENT);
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
    items: [{ productId: 1, itemType: "Product" }],
    repository,
    expectedPackagingId: "BOX-S",
    expectedMeasurementVersion: 1,
  });
  assert.equal(check.ok, false);
  assert.equal(check.reason, "packaging_version_stale");
});

test("database unavailable fails closed with no JSON fallback", async () => {
  const result = await resolveServerPackagingAssignment({
    items: [{ productId: 1, itemType: "Product" }],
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

test("checkout payment stays blocked without verified packaging assignment", () => {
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
