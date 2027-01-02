import assert from "node:assert/strict";
import test from "node:test";
import {
  attachVerifiedBusyStock,
  verifiedBusyStockForProduct,
} from "../services/inventory-catalog-busy-stock.js";

test("verified BUSY stock uses approved accounting quantity and keeps missing values unsynced", () => {
  const snapshot = {
    currentBusyStockReadable: true,
    byProduct: new Map([
      [11, { productId: 11, inventoryQuantity: 0 }],
      [12, { productId: 12, inventoryQuantity: 4.5 }],
    ]),
  };
  assert.deepEqual(verifiedBusyStockForProduct({ id: 11 }, snapshot), {
    verifiedBusyStock: 0,
    busyStockSynced: true,
  });
  assert.deepEqual(verifiedBusyStockForProduct({ id: 12 }, snapshot), {
    verifiedBusyStock: 4.5,
    busyStockSynced: true,
  });
  assert.deepEqual(verifiedBusyStockForProduct({ id: 13, stock_quantity: 9 }, snapshot), {
    verifiedBusyStock: null,
    busyStockSynced: false,
  });
  assert.deepEqual(verifiedBusyStockForProduct({ id: 12 }, { currentBusyStockReadable: false, byProduct: snapshot.byProduct }), {
    verifiedBusyStock: null,
    busyStockSynced: false,
  });
});

test("catalog attach does not copy website stock into BUSY stock", () => {
  const rows = attachVerifiedBusyStock(
    [
      { id: 12, websiteStock: 9, busyStock: 9, shopStock: 2, warehouseStock: 3 },
      { id: 13, websiteStock: 0, busyStock: 0, shopStock: null, warehouseStock: null },
    ],
    {
      currentBusyStockReadable: true,
      byProduct: new Map([[12, { productId: 12, inventoryQuantity: 4.5 }]]),
    }
  );
  assert.equal(rows[0].verifiedBusyStock, 4.5);
  assert.equal(rows[0].busyStockSynced, true);
  assert.equal(rows[0].websiteStock, 9);
  assert.equal(rows[0].shopStock, 2);
  assert.equal(rows[0].warehouseStock, 3);
  assert.equal(rows[1].verifiedBusyStock, null);
  assert.equal(rows[1].busyStockSynced, false);
  assert.equal(rows[1].websiteStock, 0);
});
