import assert from "node:assert/strict";
import test from "node:test";
import { OTP_RESEND_COOLDOWN_SECONDS, mergeCustomerCart, restoreCustomerCartItem } from "../src/lib/customerCart.js";

test("a cart restored after login keeps product id, image, category and variant details", () => {
  const item = restoreCustomerCartItem({
    cartKey: "product-7-variant-3", itemType: "Product", productId: 7, variantId: 3, name: "Pen",
    image: "https://example.test/pen.png", category: "Pens", price: 50, quantity: 2, stock: 4,
    metadata: { variantSku: "PEN-B", variantTitle: "Color: Blue" },
  });
  assert.equal(item.id, 7);
  assert.equal(item.imageUrl, "https://example.test/pen.png");
  assert.equal(item.categoryName, "Pens");
  assert.equal(item.variantSku, "PEN-B");
  assert.equal(item.variantTitle, "Color: Blue");
  assert.equal(item.isBundle, false);
  const bundle = restoreCustomerCartItem({ cartKey: "bundle-1", itemType: "Bundle", bundleId: 1, quantity: 1 });
  assert.equal(bundle.isBundle, true);
  assert.equal(bundle.id, "bundle-1");
});

test("merging a refreshed cart keeps local details and the larger quantity", () => {
  const merged = mergeCustomerCart(
    [{ cartKey: "product-7", productId: 7, name: "Pen", image: "a.png", price: 50, quantity: 2, stock: 3 }],
    [
      { cartKey: "product-7", id: 7, productId: 7, name: "Pen", imageUrl: "a.png", price: 50, quantity: 1, stock: 9, mrp: 60 },
      { cartKey: "product-8", id: 8, productId: 8, name: "Ink", price: 20, quantity: 1 },
    ]
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].quantity, 2);
  assert.equal(merged[0].stock, 3);
  assert.equal(merged[0].mrp, 60);
  assert.equal(merged[1].id, 8);
  assert.ok(OTP_RESEND_COOLDOWN_SECONDS >= 30);
});
