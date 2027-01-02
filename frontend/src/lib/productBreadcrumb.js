import { categoryListingUrl } from "./catalogListingContext.js";

function text(value) {
  return String(value ?? "").trim();
}

export function productBreadcrumbItems(product, productHref) {
  const items = [{ name: "Home", path: "/" }];
  if (!product) return items;
  const trail = Array.isArray(product.categoryTrail) ? product.categoryTrail : [];
  const seen = new Set();
  for (const category of trail) {
    const name = text(category?.name);
    const path = text(category?.path) || categoryListingUrl(category || {});
    if (!name || !path || seen.has(path)) continue;
    seen.add(path);
    items.push({ name, path });
  }
  const name = text(product.name);
  if (name) items.push({ name, path: productHref, current: true });
  return items;
}

export function productBreadcrumbSchema(items, baseUrl) {
  const base = text(baseUrl).replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: `${base}${item.path}`,
    })),
  };
}

function readSchema(node) {
  try {
    return JSON.parse(node.textContent || "{}");
  } catch {
    return {};
  }
}

export function syncBreadcrumbSchema(doc, items, fallbackBase) {
  if (!doc?.head) return () => {};
  const existing = [...doc.querySelectorAll('script[type="application/ld+json"]')]
    .find((node) => readSchema(node)["@type"] === "BreadcrumbList");
  const node = existing || doc.createElement("script");
  const previous = existing ? existing.textContent : null;
  let base = fallbackBase;
  const home = existing ? readSchema(existing).itemListElement?.[0]?.item : "";
  if (home) {
    try {
      base = new URL(home).origin;
    } catch {
      base = fallbackBase;
    }
  }
  node.type = "application/ld+json";
  node.textContent = JSON.stringify(productBreadcrumbSchema(items, base));
  if (!existing) doc.head.appendChild(node);
  return () => {
    if (existing) existing.textContent = previous;
    else node.remove();
  };
}
