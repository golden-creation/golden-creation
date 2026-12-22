import { normalizeSku } from "./catalog-sku-reconciliation.js";
import { loadUnitConfigContext, reconcileUomMappingsAgainstExistingConfig } from "./inventory-unit-config.js";
import { SCHEMA_KIND } from "./inventory-schema-compat.js";

function unitOf(value) {
  return String(value || "").trim();
}

export function buildUomMappingProposal({
  matchedRows = [],
  duplicateBusyCodes = [],
  ambiguousSkus = [],
} = {}) {
  const duplicates = new Set(duplicateBusyCodes.map((code) => normalizeSku(code)).filter(Boolean));
  const ambiguous = new Set(ambiguousSkus.map((code) => normalizeSku(code)).filter(Boolean));
  const grouped = new Map();
  const excluded = [];

  for (const row of matchedRows) {
    const sku = normalizeSku(row.sku);
    const busyUom = unitOf(row.busyUom);
    if (!sku) {
      excluded.push({ sku: "", busyUom, reason: "missing_sku" });
      continue;
    }
    const current = grouped.get(sku) || [];
    current.push({ sku, busyUom, identityType: row.identityType || "exact_catalog_match" });
    grouped.set(sku, current);
  }

  const proposed = [];
  for (const [sku, rows] of grouped.entries()) {
    const units = [...new Set(rows.map((row) => row.busyUom).filter(Boolean))];
    if (duplicates.has(sku)) {
      excluded.push({ sku, busyUom: units.join("|"), reason: "duplicate_busy_code" });
      continue;
    }
    if (ambiguous.has(sku)) {
      excluded.push({ sku, busyUom: units.join("|"), reason: "ambiguous_catalog_identity" });
      continue;
    }
    if (!units.length) {
      excluded.push({ sku, busyUom: "", reason: "missing_busy_unit" });
      continue;
    }
    if (units.length > 1) {
      excluded.push({ sku, busyUom: units.join("|"), reason: "conflicting_busy_units" });
      continue;
    }
    proposed.push({
      sku,
      busyUom: units[0],
      identityType: rows[0].identityType,
      catalogUom: "missing",
      persistence: "requires_explicit_owner_approval",
    });
  }

  proposed.sort((left, right) => left.sku.localeCompare(right.sku, "en"));
  excluded.sort((left, right) => String(left.sku).localeCompare(String(right.sku), "en"));
  return {
    proposed,
    excluded,
    proposedCount: proposed.length,
    excludedCount: excluded.length,
    applied: false,
    catalogChanged: false,
  };
}

export async function reconcileProposedUomMappings(query, proposal) {
  const context = await loadUnitConfigContext(query);
  if (context.detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return {
      ...proposal,
      reconciliation: null,
      configurationsCreated: 0,
      persistence: "requires_explicit_owner_approval",
    };
  }
  const reconciliation = reconcileUomMappingsAgainstExistingConfig({
    proposed: proposal.proposed || [],
    products: context.products,
    configs: context.configs,
    aliases: context.aliases,
    units: context.units,
    conversions: context.conversions,
  });
  return {
    ...proposal,
    reconciliation,
    configurationsCreated: 0,
    websitePricesChanged: false,
    conversionFactorsChanged: false,
    persistence: "requires_explicit_owner_approval",
  };
}
