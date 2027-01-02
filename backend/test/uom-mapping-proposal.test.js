import assert from "node:assert/strict";
import test from "node:test";
import { buildUomMappingProposal } from "../services/uom-mapping-proposal.js";

test("UOM proposal keeps exact unique identities with one valid BUSY unit", () => {
  const result = buildUomMappingProposal({
    matchedRows: [
      { sku: "001242", busyUom: "Pcs." },
      { sku: "16906", busyUom: "SET" },
      { sku: "40448", busyUom: "Pcs." },
      { sku: "40448", busyUom: "Pcs." },
      { sku: "31015", busyUom: "" },
      { sku: "11587", busyUom: "BOX" },
      { sku: "11587", busyUom: "PKT" },
      { sku: "DUP-AMB", busyUom: "Pcs." },
    ],
    duplicateBusyCodes: ["40448"],
    ambiguousSkus: ["DUP-AMB"],
  });
  assert.equal(result.applied, false);
  assert.equal(result.catalogChanged, false);
  assert.deepEqual(result.proposed.map((row) => row.sku), ["001242", "16906"]);
  assert.equal(result.proposed[0].busyUom, "Pcs.");
  assert.equal(result.excluded.some((row) => row.sku === "40448" && row.reason === "duplicate_busy_code"), true);
  assert.equal(result.excluded.some((row) => row.sku === "31015" && row.reason === "missing_busy_unit"), true);
  assert.equal(result.excluded.some((row) => row.sku === "11587" && row.reason === "conflicting_busy_units"), true);
  assert.equal(result.excluded.some((row) => row.sku === "DUP-AMB" && row.reason === "ambiguous_catalog_identity"), true);
});
