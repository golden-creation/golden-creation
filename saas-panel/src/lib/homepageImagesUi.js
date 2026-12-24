/** STEP 40-A — client helpers for Homepage hero / curated image tabs. */

export const HOMEPAGE_IMAGE_SLOT_META = Object.freeze({
  "hero-banner": {
    key: "hero-banner",
    title: "Hero Banner",
    blurb:
      "Manage the right-side homepage hero image. The left founder/logo image is not editable here. Overlays stay in place.",
    recommendedLabel: "1200 × 900 px (≈4:3 landscape)",
  },
  "curated-bundles": {
    key: "curated-bundles",
    title: "Curated Bundles",
    blurb:
      "Manage the image beside “Everything You Need For the New Semester”. Copy and buttons stay unchanged.",
    recommendedLabel: "800 × 800 px (square)",
  },
});

export const HOMEPAGE_IMAGE_SLOT_KEYS = Object.freeze(Object.keys(HOMEPAGE_IMAGE_SLOT_META));

export const HOMEPAGE_IMAGE_ACCEPT = "image/jpeg,image/jpg,image/png,image/webp,.jpg,.jpeg,.png,.webp";

export const HOMEPAGE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export function emptyHomepageImageDraft(key = "hero-banner") {
  const meta = HOMEPAGE_IMAGE_SLOT_META[key] || HOMEPAGE_IMAGE_SLOT_META["hero-banner"];
  return {
    key: meta.key,
    publishedUrl: null,
    draftUrl: null,
    draftKey: null,
    draftWidth: null,
    draftHeight: null,
    isDefault: true,
    restoreDefault: false,
    previewObjectUrl: null,
    dirty: false,
    loaded: false,
    recommended: null,
    description: meta.blurb,
  };
}

export function draftFromHomepageImageConfig(config = {}, key) {
  const slotKey = key || config.key || "hero-banner";
  const publishedUrl = config.imageUrl || null;
  return {
    ...emptyHomepageImageDraft(slotKey),
    publishedUrl,
    draftUrl: publishedUrl,
    draftKey: config.storageKey || null,
    draftWidth: config.width || null,
    draftHeight: config.height || null,
    isDefault: Boolean(config.isDefault ?? !publishedUrl),
    restoreDefault: false,
    previewObjectUrl: null,
    dirty: false,
    loaded: true,
    recommended: config.recommended || null,
    description: config.description || HOMEPAGE_IMAGE_SLOT_META[slotKey]?.blurb || "",
  };
}

export function validateHomepageImageFile(file, { maxBytes = HOMEPAGE_IMAGE_MAX_BYTES } = {}) {
  if (!file) return "Choose an image file to upload.";
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  const okType =
    ["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(type) ||
    /\.(jpe?g|png|webp)$/i.test(name);
  if (!okType) return "Only JPG, JPEG, PNG, and WebP images are supported.";
  if (Number(file.size) > maxBytes) return "Image must be 5 MB or smaller.";
  return null;
}

export function buildHomepageImageSavePayload(draft) {
  if (draft?.restoreDefault || (!draft?.draftUrl && draft?.isDefault)) {
    return { restoreDefault: true, imageUrl: null };
  }
  return {
    restoreDefault: false,
    imageUrl: draft?.draftUrl || null,
    storageKey: draft?.draftKey || null,
    width: draft?.draftWidth || null,
    height: draft?.draftHeight || null,
  };
}

export function applyUploadedMediaToDraft(draft, media) {
  return {
    ...draft,
    draftUrl: media?.url || null,
    draftKey: media?.key || null,
    draftWidth: media?.width || null,
    draftHeight: media?.height || null,
    restoreDefault: false,
    isDefault: false,
    dirty: true,
  };
}

export function applyLibraryItemToDraft(draft, item) {
  return {
    ...draft,
    draftUrl: item?.url || null,
    draftKey: item?.key || null,
    draftWidth: item?.width || null,
    draftHeight: item?.height || null,
    restoreDefault: false,
    isDefault: false,
    dirty: true,
  };
}

export function markRestoreDefaultDraft(draft) {
  return {
    ...draft,
    draftUrl: null,
    draftKey: null,
    draftWidth: null,
    draftHeight: null,
    restoreDefault: true,
    isDefault: true,
    dirty: true,
  };
}

export function previewUrlForDraft(draft, defaultPreviewUrl) {
  if (draft?.previewObjectUrl) return draft.previewObjectUrl;
  if (draft?.draftUrl) return draft.draftUrl;
  if (draft?.restoreDefault || draft?.isDefault) return defaultPreviewUrl || null;
  return draft?.publishedUrl || defaultPreviewUrl || null;
}
