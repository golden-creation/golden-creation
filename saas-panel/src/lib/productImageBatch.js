export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const PRODUCT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

export function validateProductImageFile(file) {
  const name = file?.name || "This file";
  if (!PRODUCT_IMAGE_TYPES.includes(file?.type)) {
    return `${name} must be JPG, PNG, WebP, or GIF`;
  }
  if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
    return `${name} is larger than 5 MB`;
  }
  return "";
}

export function galleryIdentity(media) {
  return [media?.url, media?.key]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
}

export function appendGalleryImages(current = [], incoming = []) {
  const seen = new Set(current.flatMap(galleryIdentity));
  const images = [...current];
  const duplicates = [];

  incoming.forEach((media) => {
    const identities = galleryIdentity(media);
    if (!identities.length || identities.some((identity) => seen.has(identity))) {
      duplicates.push(media);
      return;
    }
    identities.forEach((identity) => seen.add(identity));
    images.push(media);
  });

  return { images, duplicates };
}

export async function uploadProductImageBatch(files, { upload, removeNewUpload, existing = [] } = {}) {
  const errors = [];
  const accepted = [];

  Array.from(files || []).forEach((file) => {
    const message = validateProductImageFile(file);
    if (message) errors.push(message);
    else accepted.push(file);
  });

  const uploaded = [];
  const seen = new Set(existing.flatMap(galleryIdentity));

  for (const file of accepted) {
    try {
      const media = await upload(file);
      const identities = galleryIdentity(media);
      if (!identities.length) {
        errors.push(`${file.name} uploaded without a usable URL`);
        if (media?.key && removeNewUpload) await removeNewUpload(media.key);
        continue;
      }
      if (identities.some((identity) => seen.has(identity))) {
        errors.push(`${file.name} is already in the gallery`);
        if (media?.key && removeNewUpload) await removeNewUpload(media.key);
        continue;
      }
      identities.forEach((identity) => seen.add(identity));
      uploaded.push(media);
    } catch (error) {
      errors.push(`${file.name}: ${error?.message || "Upload failed"}`);
    }
  }

  const attempted = Array.from(files || []).length;
  const summary = errors.length
    ? `Uploaded ${uploaded.length} of ${attempted} images`
    : `Uploaded ${uploaded.length} ${uploaded.length === 1 ? "image" : "images"}`;

  return { uploaded, errors, summary };
}
