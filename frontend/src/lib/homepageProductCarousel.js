/** Homepage product carousel layout and motion helpers. */

export const HOMEPAGE_CAROUSEL_AUTOPLAY_MS = 3000;
export const HOMEPAGE_CAROUSEL_DESKTOP_MIN = 1024;
export const HOMEPAGE_CAROUSEL_TABLET_MIN = 768;
export const HOMEPAGE_CAROUSEL_SWIPE_PX = 40;

export function homepageCarouselVisibleCount(width) {
  const viewport = Number(width) || 0;
  if (viewport >= HOMEPAGE_CAROUSEL_DESKTOP_MIN) return 5;
  if (viewport >= HOMEPAGE_CAROUSEL_TABLET_MIN) return 3;
  return 2;
}

export function homepageCarouselGapPx(width) {
  return Number(width) >= HOMEPAGE_CAROUSEL_TABLET_MIN ? 20 : 16;
}

export function homepageCarouselCanScroll(productCount, visibleCount) {
  return Number(productCount) > Number(visibleCount) && Number(visibleCount) > 0;
}

export function homepageCarouselShouldAutoplay({
  productCount,
  visibleCount,
  reducedMotion = false,
  paused = false,
} = {}) {
  return (
    homepageCarouselCanScroll(productCount, visibleCount) &&
    !reducedMotion &&
    !paused
  );
}

export function wrapHomepageCarouselIndex(index, productCount) {
  const count = Number(productCount) || 0;
  if (count <= 0) return 0;
  return ((Number(index) % count) + count) % count;
}

export function homepageCarouselCloneOffset(visibleCount, canScroll) {
  return canScroll ? Number(visibleCount) || 0 : 0;
}

export function homepageCarouselSlides(products, visibleCount) {
  const items = Array.isArray(products) ? products : [];
  const visible = Math.max(1, Number(visibleCount) || 1);
  if (!homepageCarouselCanScroll(items.length, visible)) return items;
  return [...items.slice(-visible), ...items, ...items.slice(0, visible)];
}

export function homepageCarouselStepPercent(visibleCount) {
  const visible = Math.max(1, Number(visibleCount) || 1);
  return 100 / visible;
}
