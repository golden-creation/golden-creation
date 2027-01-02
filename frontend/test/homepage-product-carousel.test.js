import assert from "node:assert/strict";
import test from "node:test";

import {
  HOMEPAGE_CAROUSEL_AUTOPLAY_MS,
  homepageCarouselCanScroll,
  homepageCarouselCloneOffset,
  homepageCarouselShouldAutoplay,
  homepageCarouselSlides,
  homepageCarouselVisibleCount,
  wrapHomepageCarouselIndex,
} from "../src/lib/homepageProductCarousel.js";

test("homepage carousel shows 5 desktop, 3 tablet and 2 mobile cards", () => {
  assert.equal(homepageCarouselVisibleCount(1280), 5);
  assert.equal(homepageCarouselVisibleCount(1024), 5);
  assert.equal(homepageCarouselVisibleCount(900), 3);
  assert.equal(homepageCarouselVisibleCount(768), 3);
  assert.equal(homepageCarouselVisibleCount(767), 2);
  assert.equal(homepageCarouselVisibleCount(390), 2);
});

test("homepage carousel autoplays every 3 seconds only when extra cards exist", () => {
  assert.equal(HOMEPAGE_CAROUSEL_AUTOPLAY_MS, 3000);
  assert.equal(homepageCarouselCanScroll(5, 5), false);
  assert.equal(homepageCarouselCanScroll(5, 3), true);
  assert.equal(homepageCarouselCanScroll(1, 2), false);
  assert.equal(
    homepageCarouselShouldAutoplay({ productCount: 5, visibleCount: 2 }),
    true
  );
  assert.equal(
    homepageCarouselShouldAutoplay({
      productCount: 5,
      visibleCount: 2,
      reducedMotion: true,
    }),
    false
  );
  assert.equal(
    homepageCarouselShouldAutoplay({
      productCount: 5,
      visibleCount: 2,
      paused: true,
    }),
    false
  );
});

test("homepage carousel looping keeps assigned order and handles short lists", () => {
  const products = [1, 2, 3, 4, 5].map((id) => ({ id }));
  assert.deepEqual(
    homepageCarouselSlides(products, 5).map((item) => item.id),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    homepageCarouselSlides(products, 3).map((item) => item.id),
    [3, 4, 5, 1, 2, 3, 4, 5, 1, 2, 3]
  );
  assert.equal(homepageCarouselCloneOffset(3, true), 3);
  assert.equal(homepageCarouselCloneOffset(2, false), 0);
  assert.equal(wrapHomepageCarouselIndex(5, 5), 0);
  assert.equal(wrapHomepageCarouselIndex(-1, 5), 4);
  assert.deepEqual(homepageCarouselSlides([], 2), []);
  const twelve = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((id) => ({ id }));
  assert.equal(homepageCarouselCanScroll(12, 5), true);
  assert.equal(homepageCarouselCanScroll(12, 3), true);
  assert.equal(homepageCarouselCanScroll(12, 2), true);
  const desktopSlides = homepageCarouselSlides(twelve, 5).map((item) => item.id);
  assert.deepEqual(desktopSlides.slice(5, 17), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(new Set(desktopSlides.slice(5, 17)).size, 12);
});
