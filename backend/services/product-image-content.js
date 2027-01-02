const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DIMENSION = 8000;

const EXTENSIONS = {
  jpeg: new Set(["jpg", "jpeg"]),
  png: new Set(["png"]),
  gif: new Set(["gif"]),
  webp: new Set(["webp"]),
};

const MIME = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

export function isProductImageFolder(folder) {
  const value = String(folder || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  return value === "products" || value.startsWith("products/");
}

/** STEP 40-A — homepage hero / curated bundle uploads (JPG/PNG/WebP only). */
export function isHomepageImageFolder(folder) {
  const value = String(folder || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  return value === "homepage" || value.startsWith("homepage/");
}

function extensionOf(name) {
  return String(name || "").toLowerCase().split(".").pop();
}

function readU32(buffer, offset) {
  return buffer.readUInt32BE(offset);
}

function inspectJpeg(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) return null;
  let offset = 2;
  let seenStart = false;
  let width = 0;
  let height = 0;
  let seenEnd = false;
  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    while (buffer[offset] === 0xff && offset < buffer.length) offset += 1;
    if (offset >= buffer.length) return null;
    const marker = buffer[offset];
    offset += 1;
    if (marker === 0xd9) {
      seenEnd = true;
      break;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= buffer.length) return null;
    const size = buffer.readUInt16BE(offset);
    if (size < 2 || offset + size > buffer.length) return null;
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (size < 8) return null;
      height = buffer.readUInt16BE(offset + 3);
      width = buffer.readUInt16BE(offset + 5);
      seenStart = true;
    }
    offset += size;
  }
  if (!seenStart || !seenEnd || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
  return { format: "jpeg", width, height };
}

function inspectPng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(signature)) return null;
  if (readU32(buffer, 8) !== 13 || buffer.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  const width = readU32(buffer, 16);
  const height = readU32(buffer, 20);
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
  const end = buffer.lastIndexOf(Buffer.from("IEND"));
  if (end < 24 || end + 8 > buffer.length) return null;
  return { format: "png", width, height };
}

function inspectGif(buffer) {
  const header = buffer.subarray(0, 6).toString("ascii");
  if (buffer.length < 13 || (header !== "GIF87a" && header !== "GIF89a")) return null;
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
  if (buffer[buffer.length - 1] !== 0x3b) return null;
  return { format: "gif", width, height };
}

function inspectWebp(buffer) {
  if (buffer.length < 30 || buffer.subarray(0, 4).toString("ascii") !== "RIFF" || buffer.subarray(8, 12).toString("ascii") !== "WEBP") return null;
  const chunk = buffer.subarray(12, 16).toString("ascii");
  if (!["VP8 ", "VP8L", "VP8X"].includes(chunk)) return null;
  let width = 1;
  let height = 1;
  if (chunk === "VP8X" && buffer.length >= 30) {
    width = 1 + buffer[24] + (buffer[25] << 8) + (buffer[26] << 16);
    height = 1 + buffer[27] + (buffer[28] << 8) + (buffer[29] << 16);
  }
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
  return { format: "webp", width, height };
}

export function inspectProductImage(buffer, originalName, mimeType) {
  if (!buffer?.length) {
    const error = new Error("Image file is empty");
    error.statusCode = 400;
    throw error;
  }
  if (buffer.length > MAX_BYTES) {
    const error = new Error("Product image is larger than 5 MB");
    error.statusCode = 400;
    throw error;
  }
  const detected = inspectJpeg(buffer) || inspectPng(buffer) || inspectGif(buffer) || inspectWebp(buffer);
  if (!detected) {
    const error = new Error("Product image content is not a valid JPEG, PNG, WebP, or GIF");
    error.statusCode = 400;
    throw error;
  }
  const extension = extensionOf(originalName);
  if (!EXTENSIONS[detected.format].has(extension)) {
    const error = new Error("Product image extension does not match its content");
    error.statusCode = 400;
    throw error;
  }
  const declared = String(mimeType || "").toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== MIME[detected.format]) {
    const error = new Error("Product image type does not match its content");
    error.statusCode = 400;
    throw error;
  }
  return { ...detected, mimeType: MIME[detected.format] };
}

/**
 * STEP 40-A — homepage marketing images reuse the product raster inspectors
 * but disallow GIF and keep JPG/JPEG/PNG/WebP only.
 */
export function inspectHomepageImage(buffer, originalName, mimeType) {
  if (!buffer?.length) {
    const error = new Error("Image file is empty");
    error.statusCode = 400;
    throw error;
  }
  if (buffer.length > MAX_BYTES) {
    const error = new Error("Homepage image is larger than 5 MB");
    error.statusCode = 400;
    throw error;
  }
  const detected = inspectJpeg(buffer) || inspectPng(buffer) || inspectWebp(buffer);
  if (!detected) {
    const error = new Error("Homepage image must be a valid JPEG, PNG, or WebP file");
    error.statusCode = 400;
    throw error;
  }
  const extension = extensionOf(originalName);
  if (!EXTENSIONS[detected.format].has(extension)) {
    const error = new Error("Homepage image extension does not match its content");
    error.statusCode = 400;
    throw error;
  }
  const declared = String(mimeType || "").toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== MIME[detected.format]) {
    const error = new Error("Homepage image type does not match its content");
    error.statusCode = 400;
    throw error;
  }
  return { ...detected, mimeType: MIME[detected.format] };
}
