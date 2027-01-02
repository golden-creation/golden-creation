/** STEP 39-M / 39-O2 — client helpers for Homepage product section lists. */

export const BESTSELLERS_SLOT_COUNT = 5;
export const HOMEPAGE_SECTION_SLOT_COUNT = 5;

export const HOMEPAGE_SECTION_META = Object.freeze({
  bestsellers: {
    key: "bestsellers",
    title: "Our Bestsellers",
    blurb:
      "Add, remove, search, and reorder homepage products. Drag or use move controls to change display order.",
  },
  writing: {
    key: "writing",
    title: "Pens and pencils for everyday writing",
    blurb: "Independent writing essentials section. Same dynamic product list as Bestsellers.",
  },
  desk: {
    key: "desk",
    title: "Desk supplies for productive work",
    blurb: "Independent desk supplies section. Same dynamic product list as Bestsellers.",
  },
  art: {
    key: "art",
    title: "Art and craft picks",
    blurb: "Independent art and craft section. Same dynamic product list as Bestsellers.",
  },
});

export const HOMEPAGE_SECTION_KEYS = Object.freeze(Object.keys(HOMEPAGE_SECTION_META));

function mapSlotProduct(product, productId) {
  if (!product || !productId) return null;
  return {
    id: productId,
    name: product.name || product.label || "",
    sku: product.sku || product.subtitle?.split("·")?.[0]?.trim() || "",
    price: Number(product.price) || 0,
    image: product.image || product.imageUrl || "",
    brandName: product.brandName || product.brand_name || "",
    categoryName: product.categoryName || product.category_name || "",
    publishable: product.publishable !== false,
  };
}

export function emptyBestsellersSlots() {
  return [];
}

export function slotsFromConfig(config) {
  const source = Array.isArray(config?.slots)
    ? config.slots
    : Array.isArray(config?.productIds)
      ? config.productIds.map((productId) => ({ productId }))
      : [];
  return source
    .map((slot, index) => {
      const productId = Number(slot?.productId || slot?.product?.id || 0);
      if (!Number.isInteger(productId) || productId <= 0) return null;
      return {
        position: index + 1,
        productId,
        product: slot?.product || null,
      };
    })
    .filter(Boolean)
    .map((slot, index) => ({ ...slot, position: index + 1 }));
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
  return ids.length >= 1 && !hasDuplicateBestsellers(slots);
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
    product: mapSlotProduct(product, productId),
  };
  return next
    .filter((slot) => Number(slot.productId) > 0)
    .map((slot, slotIndex) => ({ ...slot, position: slotIndex + 1 }));
}

export function addHomepageSectionProduct(slots, product, sectionTitle = "this section") {
  const productId = product ? Number(product.id || product.value || product.productId) : null;
  if (!productId) return slotsFromConfig({ slots });
  if ((slots || []).some((slot) => Number(slot.productId) === productId)) {
    const error = new Error(`That product is already selected in ${sectionTitle}.`);
    error.code = "DUPLICATE_HOMEPAGE_SLOT";
    throw error;
  }
  return [
    ...(slots || []),
    {
      position: (slots || []).length + 1,
      productId,
      product: mapSlotProduct(product, productId),
    },
  ];
}

export function removeHomepageSectionProduct(slots, index) {
  return (slots || [])
    .filter((_, slotIndex) => slotIndex !== index)
    .map((slot, slotIndex) => ({ ...slot, position: slotIndex + 1 }));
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
