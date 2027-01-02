const JOINED_IMAGE_SEPARATOR = /(?:\s|%20)*(?:\||%7c)(?:\s|%20)*(?=https?:\/\/)/i;

export const PRODUCT_IMAGE_PLACEHOLDER = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">'
  + '<rect width="400" height="400" fill="#F7F5EF"/>'
  + '<rect x="140" y="130" width="120" height="96" rx="10" fill="none" stroke="#B8B2A0" stroke-width="6"/>'
  + '<circle cx="172" cy="162" r="10" fill="#B8B2A0"/>'
  + '<path d="M148 216l36-34 26 24 18-14 24 24" fill="none" stroke="#B8B2A0" stroke-width="6" stroke-linejoin="round"/>'
  + '<text x="200" y="270" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" fill="#8A8473">Image unavailable</text>'
  + '</svg>'
)}`;

const productImageUrls = new Set();

export function splitJoinedImageUrls(value) {
  const url = String(value ?? "").trim();
  if (!url) return [];
  if (!/^https?:\/\//i.test(url) || !JOINED_IMAGE_SEPARATOR.test(url)) return [url];
  return url.split(JOINED_IMAGE_SEPARATOR).map((item) => item.trim()).filter(Boolean);
}

export function rememberProductImage(url) {
  if (url) productImageUrls.add(url);
  return url;
}

export function applyProductImageFallback(image) {
  if (!image || String(image.tagName || "").toUpperCase() !== "IMG") return false;
  const src = image.getAttribute("src") || "";
  if (!src || src === PRODUCT_IMAGE_PLACEHOLDER || !productImageUrls.has(src)) return false;
  image.setAttribute("src", PRODUCT_IMAGE_PLACEHOLDER);
  return true;
}

export function installProductImageFallback(doc) {
  if (!doc?.addEventListener) return () => {};
  const onError = (event) => applyProductImageFallback(event.target);
  doc.addEventListener("error", onError, true);
  return () => doc.removeEventListener("error", onError, true);
}
