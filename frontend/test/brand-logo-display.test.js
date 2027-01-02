import assert from "node:assert/strict";
import test from "node:test";

import {
  HOMEPAGE_BRAND_LOGO_DESKTOP_HEIGHT,
  HOMEPAGE_BRAND_LOGO_DESKTOP_WIDTH,
  brandLogoContentBounds,
  brandLogoFrameLayout,
  brandLogoUsesWhiteCanvas,
} from "../src/lib/brandLogoDisplay.js";

function rgbaCanvas(width, height, fill) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const offset = index * 4;
    data[offset] = fill[0];
    data[offset + 1] = fill[1];
    data[offset + 2] = fill[2];
    data[offset + 3] = fill[3];
  }
  return data;
}

function paintRect(data, width, left, top, right, bottom, color) {
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const offset = (y * width + x) * 4;
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
      data[offset + 3] = color[3];
    }
  }
}

test("homepage brand logo frame stays 180 by 80 on desktop", () => {
  assert.equal(HOMEPAGE_BRAND_LOGO_DESKTOP_WIDTH, 180);
  assert.equal(HOMEPAGE_BRAND_LOGO_DESKTOP_HEIGHT, 80);
});

test("transparent padding is treated as blank space around the logo", () => {
  const width = 40;
  const height = 20;
  const data = rgbaCanvas(width, height, [0, 0, 0, 0]);
  paintRect(data, width, 12, 6, 28, 14, [220, 20, 20, 255]);

  const bounds = brandLogoContentBounds(data, width, height);
  assert.equal(bounds.trimmed, true);
  assert.equal(bounds.left, 10);
  assert.equal(bounds.top, 4);
  assert.equal(bounds.right, 30);
  assert.equal(bounds.bottom, 16);
});

test("white canvas padding is trimmed while coloured badge backgrounds stay intact", () => {
  const width = 30;
  const height = 30;
  const white = rgbaCanvas(width, height, [255, 255, 255, 255]);
  paintRect(white, width, 8, 8, 22, 22, [200, 30, 30, 255]);
  assert.equal(brandLogoUsesWhiteCanvas(white, width, height), true);
  const whiteBounds = brandLogoContentBounds(white, width, height);
  assert.equal(whiteBounds.trimmed, true);
  assert.equal(whiteBounds.left, 6);
  assert.equal(whiteBounds.top, 6);
  assert.equal(whiteBounds.right, 24);
  assert.equal(whiteBounds.bottom, 24);

  const badge = rgbaCanvas(width, height, [2, 82, 138, 255]);
  paintRect(badge, width, 6, 8, 24, 18, [255, 255, 255, 255]);
  assert.equal(brandLogoUsesWhiteCanvas(badge, width, height), false);
  const badgeBounds = brandLogoContentBounds(badge, width, height);
  assert.equal(badgeBounds.trimmed, false);
  assert.equal(badgeBounds.left, 0);
  assert.equal(badgeBounds.top, 0);
  assert.equal(badgeBounds.right, width);
  assert.equal(badgeBounds.bottom, height);
});

test("trimmed logos scale to fit the frame without stretching or cropping artwork", () => {
  const layout = brandLogoFrameLayout({
    naturalWidth: 100,
    naturalHeight: 50,
    bounds: { left: 20, top: 10, right: 80, bottom: 40 },
    frameWidth: 180,
    frameHeight: 80,
  });

  assert.equal(layout.scale, 80 / 30);
  assert.equal(layout.width / layout.height, 2);
  assert.equal(layout.left + 50 * layout.scale, 90);
  assert.equal(layout.top + 25 * layout.scale, 40);
  assert.ok(60 * layout.scale <= 180);
  assert.ok(30 * layout.scale <= 80);
});
