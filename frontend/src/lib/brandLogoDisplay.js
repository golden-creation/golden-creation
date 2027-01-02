export const HOMEPAGE_BRAND_LOGO_DESKTOP_WIDTH = 180;
export const HOMEPAGE_BRAND_LOGO_DESKTOP_HEIGHT = 80;
export const HOMEPAGE_BRAND_LOGO_MOBILE_WIDTH = 144;
export const HOMEPAGE_BRAND_LOGO_MOBILE_HEIGHT = 64;

const ALPHA_BLANK = 28;
const WHITE_BLANK = 242;
const MIN_CONTENT_SIZE = 8;
const CONTENT_PAD = 2;

function pixelOffset(width, x, y) {
  return (y * width + x) * 4;
}

function isNearWhite(data, offset) {
  return (
    data[offset] >= WHITE_BLANK &&
    data[offset + 1] >= WHITE_BLANK &&
    data[offset + 2] >= WHITE_BLANK
  );
}

function cornerIsOpaqueWhite(data, width, height, x, y) {
  const offset = pixelOffset(width, x, y);
  return data[offset + 3] >= ALPHA_BLANK && isNearWhite(data, offset);
}

export function brandLogoUsesWhiteCanvas(data, width, height) {
  if (!data || width < 2 || height < 2) {
    return false;
  }

  return (
    cornerIsOpaqueWhite(data, width, height, 0, 0) &&
    cornerIsOpaqueWhite(data, width, height, width - 1, 0) &&
    cornerIsOpaqueWhite(data, width, height, 0, height - 1) &&
    cornerIsOpaqueWhite(data, width, height, width - 1, height - 1)
  );
}

function isBlankPixel(data, offset, trimWhite) {
  if (data[offset + 3] < ALPHA_BLANK) {
    return true;
  }

  return trimWhite && isNearWhite(data, offset);
}

export function brandLogoContentBounds(data, width, height) {
  const full = {
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    trimmed: false,
  };

  if (!data || width <= 0 || height <= 0) {
    return full;
  }

  const trimWhite = brandLogoUsesWhiteCanvas(data, width, height);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isBlankPixel(data, pixelOffset(width, x, y), trimWhite)) {
        continue;
      }

      if (x < left) left = x;
      if (y < top) top = y;
      if (x > right) right = x;
      if (y > bottom) bottom = y;
    }
  }

  if (right < left || bottom < top) {
    return full;
  }

  left = Math.max(0, left - CONTENT_PAD);
  top = Math.max(0, top - CONTENT_PAD);
  right = Math.min(width, right + 1 + CONTENT_PAD);
  bottom = Math.min(height, bottom + 1 + CONTENT_PAD);

  const contentWidth = right - left;
  const contentHeight = bottom - top;
  if (contentWidth < MIN_CONTENT_SIZE || contentHeight < MIN_CONTENT_SIZE) {
    return full;
  }

  const trimmed =
    left > 0 || top > 0 || right < width || bottom < height;

  return { left, top, right, bottom, trimmed };
}

export function brandLogoFrameLayout({
  naturalWidth,
  naturalHeight,
  bounds,
  frameWidth,
  frameHeight,
}) {
  const width = Number(naturalWidth) || 0;
  const height = Number(naturalHeight) || 0;
  const boxWidth = Number(frameWidth) || 0;
  const boxHeight = Number(frameHeight) || 0;

  if (width <= 0 || height <= 0 || boxWidth <= 0 || boxHeight <= 0) {
    return null;
  }

  const content = bounds || {
    left: 0,
    top: 0,
    right: width,
    bottom: height,
  };
  const contentWidth = Math.max(1, content.right - content.left);
  const contentHeight = Math.max(1, content.bottom - content.top);
  const scale = Math.min(boxWidth / contentWidth, boxHeight / contentHeight);
  const imageWidth = width * scale;
  const imageHeight = height * scale;
  const contentCenterX = (content.left + content.right) / 2;
  const contentCenterY = (content.top + content.bottom) / 2;

  return {
    width: imageWidth,
    height: imageHeight,
    left: boxWidth / 2 - contentCenterX * scale,
    top: boxHeight / 2 - contentCenterY * scale,
    scale,
  };
}

export function readBrandLogoBounds(image) {
  if (!image || !image.naturalWidth || !image.naturalHeight) {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return null;
  }

  try {
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    return brandLogoContentBounds(pixels.data, pixels.width, pixels.height);
  } catch {
    return null;
  }
}
