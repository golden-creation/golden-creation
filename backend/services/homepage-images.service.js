/**
 * STEP 40-A — Homepage hero banner + curated bundles image configuration.
 * Persists in existing store_settings (no new tables). Media via Spaces + media_assets.
 */
import db from "../config/db.js";
import { uploadBufferToSpaces } from "./media-storage.service.js";
import { registerMediaAsset } from "./media-reference.service.js";
import {
  inspectHomepageImage,
  isHomepageImageFolder,
} from "./product-image-content.js";

export const HOMEPAGE_IMAGE_SLOTS = Object.freeze({
  "hero-banner": {
    key: "hero-banner",
    settingKey: "homepage_hero_banner_image",
    title: "Hero Banner",
    description:
      "Right-side homepage hero image. Left founder/logo image stays fixed. Overlays (“New collections weekly”, “Office, School & Gifts”) remain.",
    folder: "homepage/hero-banner",
    alt: "Curated stationery desk layout",
    recommended: {
      width: 1200,
      height: 900,
      label: "1200 × 900 px (≈4:3)",
      minWidth: 800,
      minHeight: 500,
      aspectHint: "Landscape that crops cleanly with object-cover at 250–460px height",
    },
    defaultAssetPath: "/assets/a2.webp",
    defaultNote: "Built-in office desk hero (a2.webp)",
  },
  "curated-bundles": {
    key: "curated-bundles",
    settingKey: "homepage_curated_bundles_image",
    title: "Curated Bundles",
    description:
      "Image beside “Everything You Need For the New Semester”. Headings, copy, and Shop The Bundle button stay unchanged.",
    folder: "homepage/curated-bundles",
    alt: "Curated stationery bundle",
    recommended: {
      width: 800,
      height: 800,
      label: "800 × 800 px (square)",
      minWidth: 400,
      minHeight: 400,
      aspectHint: "Square or near-square that fits max-w-sm rounded-xl object-cover",
    },
    defaultAssetPath: "/assets/curated.webp",
    defaultNote: "Built-in circular multicolour curated image (curated.webp)",
  },
});

export const HOMEPAGE_IMAGE_SLOT_KEYS = Object.freeze(Object.keys(HOMEPAGE_IMAGE_SLOTS));

const ALLOWED_SETTING_CATEGORY = "homepage";

function cleanString(value) {
  return String(value ?? "").trim();
}

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

export function resolveHomepageImageSlot(slotKey) {
  const raw = cleanString(slotKey).toLowerCase();
  if (!raw) return null;
  return HOMEPAGE_IMAGE_SLOTS[raw] || null;
}

export function isSafeHomepageImageUrl(value) {
  const url = cleanString(value);
  if (!url) return false;
  if (url.startsWith("javascript:") || url.startsWith("data:") || url.startsWith("vbscript:")) {
    return false;
  }
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    return true;
  } catch {
    return false;
  }
}

function parseStoredValue(raw) {
  const text = cleanString(raw);
  if (!text) return { imageUrl: null, storageKey: null, width: null, height: null };
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      const imageUrl = cleanString(parsed.imageUrl || parsed.url || "");
      return {
        imageUrl: imageUrl || null,
        storageKey: cleanString(parsed.storageKey || parsed.key || "") || null,
        width: Number(parsed.width) > 0 ? Number(parsed.width) : null,
        height: Number(parsed.height) > 0 ? Number(parsed.height) : null,
      };
    } catch {
      return { imageUrl: null, storageKey: null, width: null, height: null };
    }
  }
  return { imageUrl: text, storageKey: null, width: null, height: null };
}

function serializeStoredValue({ imageUrl, storageKey, width, height }) {
  return JSON.stringify({
    imageUrl: cleanString(imageUrl),
    storageKey: cleanString(storageKey) || null,
    width: Number(width) > 0 ? Number(width) : null,
    height: Number(height) > 0 ? Number(height) : null,
    updatedAt: new Date().toISOString(),
  });
}

async function readSetting(settingKey) {
  const rows = await dbQuery(
    `
      SELECT setting_key, setting_value, updated_at
      FROM store_settings
      WHERE setting_key = ?
      LIMIT 1
    `,
    [settingKey]
  );
  return rows[0] || null;
}

async function upsertSetting(settingKey, value) {
  await dbQuery(
    `
      INSERT INTO store_settings (setting_key, setting_value, category)
      VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE
        setting_value = VALUES(setting_value),
        category = VALUES(category)
    `,
    [settingKey, value, ALLOWED_SETTING_CATEGORY]
  );
}

function buildSlotPayload(slot, row) {
  const stored = parseStoredValue(row?.setting_value);
  const hasCustom = Boolean(stored.imageUrl && isSafeHomepageImageUrl(stored.imageUrl));
  return {
    key: slot.key,
    title: slot.title,
    description: slot.description,
    folder: slot.folder,
    alt: slot.alt,
    recommended: slot.recommended,
    defaultNote: slot.defaultNote,
    defaultAssetPath: slot.defaultAssetPath,
    imageUrl: hasCustom ? stored.imageUrl : null,
    storageKey: hasCustom ? stored.storageKey : null,
    width: hasCustom ? stored.width : null,
    height: hasCustom ? stored.height : null,
    isDefault: !hasCustom,
    updatedAt: row?.updated_at || null,
    acceptedFormats: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    maxBytes: 5 * 1024 * 1024,
  };
}

export async function getHomepageImageAdminConfig(slotKey) {
  const slot = resolveHomepageImageSlot(slotKey);
  if (!slot) {
    const error = new Error("Unknown homepage image slot");
    error.statusCode = 404;
    throw error;
  }
  const row = await readSetting(slot.settingKey);
  return buildSlotPayload(slot, row);
}

export async function getAllHomepageImagesAdminConfig() {
  const images = {};
  for (const key of HOMEPAGE_IMAGE_SLOT_KEYS) {
    images[key] = await getHomepageImageAdminConfig(key);
  }
  return { images };
}

export async function getHomepageImagePublicConfig(slotKey) {
  const admin = await getHomepageImageAdminConfig(slotKey);
  return {
    key: admin.key,
    imageUrl: admin.isDefault ? null : admin.imageUrl,
    isDefault: admin.isDefault,
    alt: admin.alt,
  };
}

export async function getAllHomepageImagesPublicConfig() {
  const images = {};
  for (const key of HOMEPAGE_IMAGE_SLOT_KEYS) {
    images[key] = await getHomepageImagePublicConfig(key);
  }
  return { images };
}

export function validateHomepageImageDimensions(slot, width, height) {
  const minW = Number(slot.recommended.minWidth || 0);
  const minH = Number(slot.recommended.minHeight || 0);
  if (width < minW || height < minH) {
    return `${slot.title} image must be at least ${minW}×${minH} px (got ${width}×${height}). Recommended ${slot.recommended.label}.`;
  }
  return null;
}

export async function uploadHomepageImageBuffer({
  slotKey,
  buffer,
  originalName,
  mimeType,
  uploadedBy,
}) {
  const slot = resolveHomepageImageSlot(slotKey);
  if (!slot) {
    const error = new Error("Unknown homepage image slot");
    error.statusCode = 404;
    throw error;
  }
  if (!isHomepageImageFolder(slot.folder)) {
    const error = new Error("Invalid homepage image folder");
    error.statusCode = 400;
    throw error;
  }

  const inspected = inspectHomepageImage(buffer, originalName, mimeType);
  const dimensionError = validateHomepageImageDimensions(
    slot,
    inspected.width,
    inspected.height
  );
  if (dimensionError) {
    const error = new Error(dimensionError);
    error.statusCode = 400;
    throw error;
  }

  const media = await uploadBufferToSpaces({
    buffer,
    originalName,
    mimeType: inspected.mimeType,
    folder: slot.folder,
  });

  await registerMediaAsset({
    ...media,
    folder: slot.folder,
    uploadedBy,
    width: inspected.width,
    height: inspected.height,
    ownerType: "homepage_image",
    ownerId: null,
    altText: slot.alt,
    titleText: slot.title,
  });

  return {
    url: media.url,
    key: media.key,
    mimeType: inspected.mimeType,
    size: media.size,
    width: inspected.width,
    height: inspected.height,
    folder: slot.folder,
  };
}

export async function saveHomepageImageAdminConfig(slotKey, payload = {}) {
  const slot = resolveHomepageImageSlot(slotKey);
  if (!slot) {
    const error = new Error("Unknown homepage image slot");
    error.statusCode = 404;
    throw error;
  }

  const restoreDefault = Boolean(
    payload.restoreDefault || payload.useDefault || payload.imageUrl === null
  );

  if (restoreDefault || cleanString(payload.imageUrl) === "") {
    await upsertSetting(slot.settingKey, "");
    return getHomepageImageAdminConfig(slotKey);
  }

  const imageUrl = cleanString(payload.imageUrl || payload.url);
  if (!isSafeHomepageImageUrl(imageUrl)) {
    const error = new Error("A valid http(s) or site-relative image URL is required");
    error.statusCode = 400;
    throw error;
  }

  await upsertSetting(
    slot.settingKey,
    serializeStoredValue({
      imageUrl,
      storageKey: payload.storageKey || payload.key || null,
      width: payload.width,
      height: payload.height,
    })
  );

  return getHomepageImageAdminConfig(slotKey);
}

export async function listHomepageImageLibrary({ slotKey, q = "", limit = 48 } = {}) {
  const slot = slotKey ? resolveHomepageImageSlot(slotKey) : null;
  const take = Math.min(Math.max(Number(limit) || 48, 1), 96);
  const needle = cleanString(q).toLowerCase();
  const params = [];
  let folderClause = `(folder LIKE 'homepage/%' OR folder = 'homepage' OR folder LIKE 'admin%' OR folder LIKE 'collections%' OR folder LIKE 'bundles%')`;
  if (slot) {
    folderClause = `(folder = ? OR folder LIKE 'homepage/%' OR folder LIKE 'admin%' OR folder LIKE 'collections%' OR folder LIKE 'bundles%')`;
    params.push(slot.folder);
  }
  if (needle) {
    params.push(`%${needle}%`, `%${needle}%`, `%${needle}%`);
  }
  params.push(take);

  const rows = await dbQuery(
    `
      SELECT id, storage_key, public_url, mime_type, folder, width, height, created_at, alt_text, title_text
      FROM media_assets
      WHERE status <> 'Deleted'
        AND mime_type LIKE 'image/%'
        AND ${folderClause}
        ${
          needle
            ? "AND (LOWER(public_url) LIKE ? OR LOWER(COALESCE(alt_text,'')) LIKE ? OR LOWER(COALESCE(folder,'')) LIKE ?)"
            : ""
        }
      ORDER BY
        CASE WHEN folder LIKE 'homepage/%' THEN 0 ELSE 1 END,
        id DESC
      LIMIT ?
    `,
    params
  );

  return {
    items: (rows || []).map((row) => ({
      id: row.id,
      url: row.public_url,
      key: row.storage_key,
      mimeType: row.mime_type,
      folder: row.folder,
      width: row.width,
      height: row.height,
      alt: row.alt_text || row.title_text || "",
      createdAt: row.created_at,
    })),
  };
}
