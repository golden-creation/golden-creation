import { rememberProductImage } from "./productImages.js";

export const OTP_RESEND_COOLDOWN_SECONDS = 30;

export function restoreCustomerCartItem(item) {
  if (!item) return item;
  const isBundle = Boolean(item.isBundle || item.itemType === "Bundle");
  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  return {
    ...item,
    id: item.id || (isBundle ? `bundle-${item.bundleId || item.cartKey}` : item.productId),
    isBundle,
    categoryName: item.categoryName || item.category || "",
    imageUrl: rememberProductImage(item.imageUrl || item.image || ""),
    variantSku: item.variantSku || metadata.variantSku || "",
    variantTitle: item.variantTitle || metadata.variantTitle || "",
    quantity: Math.max(1, Number(item.quantity) || 1),
  };
}

export function mergeCustomerCart(remoteItems = [], localItems = []) {
  const cartByKey = new Map(
    remoteItems.map((item) => [item.cartKey || `product-${item.id || item.productId}`, restoreCustomerCartItem(item)])
  );
  localItems.forEach((item) => {
    const key = item.cartKey || `product-${item.id || item.productId}`;
    const remote = cartByKey.get(key);
    if (!remote) {
      cartByKey.set(key, restoreCustomerCartItem(item));
    } else {
      cartByKey.set(key, {
        ...remote,
        ...item,
        stock: remote.stock ?? item.stock,
        price: Number(item.quantity) > remote.quantity ? item.price : remote.price,
        quantity: Math.max(Number(item.quantity) || 1, remote.quantity),
      });
    }
  });
  return Array.from(cartByKey.values());
}
