/** STEP 39-M / 39-O2 — client helpers for Homepage product section slots. */

export const BESTSELLERS_SLOT_COUNT = 5;
export const HOMEPAGE_SECTION_SLOT_COUNT = 5;

export const HOMEPAGE_SECTION_META = Object.freeze({
  bestsellers: {
    key: "bestsellers",
    title: "Our Bestsellers",
    blurb:
      "Exactly 5 product slots. Search by name, SKU, or brand. Drag or use move controls to reorder.",
  },
  writing: {
    key: "writing",
    title: "Pens and pencils for everyday writing",
    blurb: "Independent writing essentials section. Same five-slot rules as Bestsellers.",
  },
  desk: {
    key: "desk",
    title: "Desk supplies for productive work",
    blurb: "Independent desk supplies section. Same five-slot rules as Bestsellers.",
  },
  art: {
    key: "art",
    title: "Art and craft picks",
    blurb: "Independent art and craft section. Same five-slot rules as Bestsellers.",
  },
});

export const HOMEPAGE_SECTION_KEYS = Object.freeze(Object.keys(HOMEPAGE_SECTION_META));

export function emptyBestsellersSlots(count = HOMEPAGE_SECTION_SLOT_COUNT) {
  return Array.from({ length: count }, (_, index) => ({
    position: index + 1,
    productId: null,
    product: null,
  }));
}

export function slotsFromConfig(config) {
  const base = emptyBestsellersSlots(config?.slotCount || HOMEPAGE_SECTION_SLOT_COUNT);
  const source = Array.isArray(config?.slots) ? config.slots : [];
  return base.map((slot, index) => {
    const next = source[index] || {};
    return {
      position: index + 1,
      productId: next.productId ? Number(next.productId) : null,
      product: next.product || null,
    };
  });
}

export function productIdsFromSlots(slots) {
  return (slots || [])
    .map((slot) => Number(slot?.productId || slot?.product?.id || 0))
    .filter((id) => Number.isInteger(id) && id > 0);
}

export function hasDuplicateBestsellers(slots) {
  const ids = productIdsFromSlots(slots);
  return ids.length !== new Set(ids).size;
}

export function canPublishBestsellersVisible(slots, visible) {
  if (!visible) return true;
  const ids = productIdsFromSlots(slots);
  return ids.length === HOMEPAGE_SECTION_SLOT_COUNT && !hasDuplicateBestsellers(slots);
}

export function moveBestsellersSlot(slots, fromIndex, toIndex) {
  const next = [...slots];
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= next.length ||
    toIndex >= next.length ||
    fromIndex === toIndex
  ) {
    return next.map((slot, index) => ({ ...slot, position: index + 1 }));
  }
  const [item] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item);
  return next.map((slot, index) => ({ ...slot, position: index + 1 }));
}

export function assignBestsellersSlot(slots, index, product, sectionTitle = "this section") {
  const next = slots.map((slot) => ({ ...slot }));
  if (index < 0 || index >= next.length) return next;
  const productId = product ? Number(product.id || product.value || product.productId) : null;
  if (
    productId &&
    next.some((slot, slotIndex) => slotIndex !== index && Number(slot.productId) === productId)
  ) {
    const error = new Error(`That product is already selected in another ${sectionTitle} slot.`);
    error.code = "DUPLICATE_HOMEPAGE_SLOT";
    throw error;
  }
  next[index] = {
    position: index + 1,
    productId: productId || null,
    product: product
      ? {
          id: productId,
          name: product.name || product.label || "",
          sku: product.sku || product.subtitle?.split("·")?.[0]?.trim() || "",
          price: Number(product.price) || 0,
          image: product.image || product.imageUrl || "",
          brandName: product.brandName || product.brand_name || "",
          categoryName: product.categoryName || product.category_name || "",
          publishable: product.publishable !== false,
        }
      : null,
  };
  return next;
}

export function normalizeDraftBrowseCategoryIds(config = {}) {
  if (Array.isArray(config.browseCategoryIds) && config.browseCategoryIds.length) {
    return [
      ...new Set(
        config.browseCategoryIds
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];
  }
  if (config.browseCategoryId != null && config.browseCategoryId !== "") {
    const single = Number(config.browseCategoryId);
    return Number.isInteger(single) && single > 0 ? [single] : [];
  }
  return [];
}

export function buildBestsellersSavePayload(slots, visible, browseCategoryIds, extras = {}) {
  const payload = {
    visible: Boolean(visible),
    productIds: productIdsFromSlots(slots),
  };
  if (browseCategoryIds !== undefined) {
    const ids = Array.isArray(browseCategoryIds)
      ? [
          ...new Set(
            browseCategoryIds
              .map((id) => Number(id))
              .filter((id) => Number.isInteger(id) && id > 0)
          ),
        ]
      : [];
    payload.browseCategoryIds = ids;
    payload.browseCategoryId = ids.length ? ids[0] : null;
  }
  if (extras.browseCollectionSlug !== undefined) {
    payload.browseCollectionSlug = extras.browseCollectionSlug;
  }
  return payload;
}

export function emptyHomepageSectionDraft(config = {}) {
  const browseCategoryIds = normalizeDraftBrowseCategoryIds(config);
  return {
    key: config.key || null,
    visible: config.visible !== false,
    slots: slotsFromConfig(config),
    browseCategoryIds,
    browseCategoryId: browseCategoryIds.length ? browseCategoryIds[0] : null,
    browseCategories: Array.isArray(config.browseCategories) ? config.browseCategories : [],
    browseCategoryPath: config.browseCategoryPath || null,
    browseCategoryName: config.browseCategoryName || null,
    browseCollectionSlug: config.browseCollectionSlug || null,
    browseUrl: config.browseUrl || null,
    matchingProductCount:
      config.matchingProductCount == null ? null : Number(config.matchingProductCount),
    scopeMismatches: Array.isArray(config.scopeMismatches) ? config.scopeMismatches : [],
    replacementSuggestions: Array.isArray(config.replacementSuggestions)
      ? config.replacementSuggestions
      : [],
    dirty: false,
    loaded: Boolean(config?.slots || config?.productIds),
  };
}
