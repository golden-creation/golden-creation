import { preserveItemCode } from "./inventory-reconciliation.js";

export const PRODUCTION_CATALOG_CONFLICT_SKUS = [
  "17361-C",
  "17360-C",
  "17362-C",
  "17091-C",
  "17092-C",
  "17286-C",
  "17094-C",
  "17095-C",
  "17097-C",
  "17474-C",
  "17475-C",
  "17476-C",
  "17437-C",
  "17438-C",
  "17439-C",
  "9627",
];

export const LOCAL_ONLY_DUPLICATE_SKUS = ["30928", "30930"];

export const PRODUCTION_BTC_CONFLICT_SKUS = ["8793", "19536"];

export function normalizeCatalogIdentity(value) {
  return preserveItemCode(value ?? "").trim();
}

export function catalogIdentityKey(item = {}) {
  const sku = normalizeCatalogIdentity(item.itemCode ?? item.sku ?? item.identity ?? "");
  const productId = Number(item.productId ?? item.product_id);
  const variantId = item.variantId ?? item.variant_id;
  if (!Number.isFinite(productId) || productId <= 0 || !sku) return sku;
  return `p${productId}:v${variantId ? Number(variantId) : 0}:${sku}`;
}

export function btcCaseIdentity(row = {}) {
  const explicit = String(row.caseRef ?? row.case_ref ?? row["Case Ref"] ?? "").trim();
  if (explicit) return explicit;
  if (row.id != null && row.id !== "") return `BTC-HIST-${row.id}`;
  return "";
}

function memberRecord(item, identity) {
  return {
    identity,
    catalogIdentity: catalogIdentityKey(item),
    productId: item.productId ?? item.product_id ?? null,
    variantId: item.variantId ?? item.variant_id ?? null,
    productName: item.productName || item.name || "",
    matchKind: item.matchKind || "",
    originalSku: identity,
  };
}

export function detectDuplicateCatalogIdentities(identities = []) {
  const groups = new Map();
  for (const item of identities) {
    const identity = normalizeCatalogIdentity(item.itemCode ?? item.identity ?? item);
    if (!identity) continue;
    const current = groups.get(identity) || [];
    current.push(memberRecord(item, identity));
    groups.set(identity, current);
  }
  return [...groups.entries()]
    .filter(([, members]) => members.length > 1)
    .map(([identity, members]) => classifySkuCollision({ identity, members }));
}

export function classifySkuCollision({ identity, members = [] } = {}) {
  const catalogKeys = new Set(members.map((member) => member.catalogIdentity).filter(Boolean));
  const productIds = new Set(members.map((member) => Number(member.productId)).filter((id) => Number.isFinite(id)));
  const matchKinds = new Set(members.map((member) => member.matchKind).filter(Boolean));
  const uniqueCatalogKeys = catalogKeys.size === members.length && members.length > 1;
  const parentVariant = uniqueCatalogKeys
    && productIds.size > 1
    && matchKinds.has("product_sku")
    && matchKinds.has("verified_variant_sku");
  const genuineDuplicate = !parentVariant;
  return {
    identity,
    memberCount: members.length,
    members,
    parentVariantCollision: parentVariant,
    genuineDuplicate,
    resolvedByCatalogIdentity: parentVariant,
    originalSkusPreserved: true,
    skuRenamed: false,
    productsMerged: false,
    quarantined: true,
    busyMappingQuarantined: true,
    populationEligible: parentVariant,
    approvedMapping: false,
    resolution: parentVariant ? "parent_variant_identity_separated" : "owner_verification_required",
  };
}

export function classifyCatalogCollisions(identities = []) {
  const skuCollisions = detectDuplicateCatalogIdentities(identities);
  const parentVariantCollisions = skuCollisions.filter((group) => group.parentVariantCollision);
  const genuineDuplicates = skuCollisions.filter((group) => group.genuineDuplicate);
  return {
    skuCollisions,
    parentVariantCollisions,
    genuineDuplicates,
    quarantinedSkus: [...new Set(skuCollisions.map((group) => group.identity))],
    genuineDuplicateSkus: [...new Set(genuineDuplicates.map((group) => group.identity))],
    parentVariantSkus: [...new Set(parentVariantCollisions.map((group) => group.identity))],
  };
}

export function duplicateCatalogIdentityConflicts(identities = [], worksheetKey = "catalog") {
  const conflicts = [];
  for (const group of detectDuplicateCatalogIdentities(identities)) {
    for (const member of group.members.slice(1)) {
      conflicts.push({
        worksheet: worksheetKey,
        identity: group.identity,
        itemCode: group.identity,
        catalogIdentity: member.catalogIdentity,
        productId: member.productId,
        variantId: member.variantId,
        error: group.parentVariantCollision
          ? "Parent and variant share an original SKU; catalog identity is separated"
          : "Duplicate catalog identity",
        quarantined: true,
        approvedMapping: false,
        blocking: group.genuineDuplicate,
      });
    }
  }
  return conflicts;
}

export function populationIdentitiesFromCatalog({ products = [], variants = [] } = {}) {
  const variantsByProduct = new Map();
  for (const variant of variants) {
    const list = variantsByProduct.get(Number(variant.product_id ?? variant.productId)) || [];
    list.push(variant);
    variantsByProduct.set(Number(variant.product_id ?? variant.productId), list);
  }
  const identities = [];
  for (const product of products) {
    if (product.deleted_at) continue;
    const productId = Number(product.id);
    const productVariants = variantsByProduct.get(productId) || [];
    if (!productVariants.length) {
      const sku = normalizeCatalogIdentity(product.sku);
      if (!sku) continue;
      identities.push({
        itemCode: sku,
        productId,
        variantId: null,
        productName: product.name || "",
        matchKind: "product_sku",
        catalogIdentity: catalogIdentityKey({ itemCode: sku, productId, variantId: null }),
      });
      continue;
    }
    for (const variant of productVariants) {
      const sku = normalizeCatalogIdentity(variant.sku);
      if (!sku) continue;
      identities.push({
        itemCode: sku,
        productId,
        variantId: Number(variant.id),
        productName: product.name || "",
        matchKind: "verified_variant_sku",
        catalogIdentity: catalogIdentityKey({ itemCode: sku, productId, variantId: Number(variant.id) }),
      });
    }
  }
  return identities;
}

export function quarantineUnresolvedIdentities(identities = [], collisions = classifyCatalogCollisions(identities)) {
  const genuine = new Set(collisions.genuineDuplicateSkus || []);
  const busyQuarantine = new Set(collisions.quarantinedSkus || []);
  return identities.map((item) => {
    const identity = normalizeCatalogIdentity(item.itemCode);
    const genuineDuplicate = genuine.has(identity);
    const quarantined = busyQuarantine.has(identity);
    return {
      ...item,
      catalogIdentity: item.catalogIdentity || catalogIdentityKey(item),
      quarantined,
      genuineDuplicate,
      approvedMapping: false,
      populationEligible: !genuineDuplicate,
      operationalEligible: !quarantined,
    };
  });
}

export function isOperationallyQuarantinedSku(sku, collisions = {}) {
  const identity = normalizeCatalogIdentity(sku);
  return Boolean(identity) && (collisions.quarantinedSkus || []).includes(identity);
}

async function tableExists(query, table) {
  const rows = await query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

export async function loadCatalogIdentitiesForQuarantine(query) {
  const products = await query(
    `SELECT p.id, p.sku, p.name
       FROM products p
      WHERE p.deleted_at IS NULL`
  ).catch(() => query("SELECT id, sku, name FROM products").catch(() => []));
  const variants = await query("SELECT id, product_id, sku FROM product_variants").catch(() => []);
  return populationIdentitiesFromCatalog({ products, variants });
}

export async function loadOperationalQuarantine(query) {
  const identities = await loadCatalogIdentitiesForQuarantine(query);
  const collisions = classifyCatalogCollisions(identities);
  const persisted = [];
  if (await tableExists(query, "inventory_sheet_row_versions")) {
    const rows = await query(
      "SELECT row_identity, payload_json FROM inventory_sheet_row_versions WHERE worksheet_key = ?",
      ["quarantine_exclusion"]
    ).catch(() => []);
    for (const row of rows) {
      persisted.push({
        rowIdentity: row.row_identity,
        payload: typeof row.payload_json === "string" ? JSON.parse(row.payload_json || "{}") : (row.payload_json || {}),
      });
    }
  }
  const persistedSkus = persisted
    .map((row) => normalizeCatalogIdentity(row.payload?.itemCode || row.payload?.identity || ""))
    .filter(Boolean);
  return {
    ...collisions,
    identities,
    persistedExclusions: persisted,
    quarantinedSkus: [...new Set([...(collisions.quarantinedSkus || []), ...persistedSkus])],
    operationalStockBlocked: true,
    busyPostingBlocked: true,
    websiteStockUpdateBlocked: true,
    approvedMapping: false,
  };
}

export async function assertIdentityNotQuarantinedForOperations(query, sku, action = "Operational stock action") {
  const identity = normalizeCatalogIdentity(sku);
  if (!identity) return false;
  const quarantine = await loadOperationalQuarantine(query);
  if (isOperationallyQuarantinedSku(identity, quarantine)) {
    const error = new Error(`${action} is blocked for quarantined identity ${identity}`);
    error.status = 409;
    throw error;
  }
  return false;
}
