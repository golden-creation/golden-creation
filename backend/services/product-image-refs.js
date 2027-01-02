const JOINED_IMAGE_SEPARATOR = /(?:\s|%20)*(?:\||%7c)(?:\s|%20)*(?=https?:\/\/)/i;

export function splitJoinedImageUrls(value) {
  const url = String(value ?? "").trim();
  if (!url) return [];
  if (!/^https?:\/\//i.test(url) || !JOINED_IMAGE_SEPARATOR.test(url)) return [url];
  return url.split(JOINED_IMAGE_SEPARATOR).map((item) => item.trim()).filter(Boolean);
}
