import React, { useEffect, useRef, useState } from "react";
import chevron from "../assets/chevron.png";
import { SkeletonBlock } from "./Skeleton";
import {
  HOMEPAGE_CAROUSEL_AUTOPLAY_MS,
  HOMEPAGE_CAROUSEL_SWIPE_PX,
  homepageCarouselCanScroll,
  homepageCarouselCloneOffset,
  homepageCarouselGapPx,
  homepageCarouselShouldAutoplay,
  homepageCarouselSlides,
  homepageCarouselVisibleCount,
} from "../lib/homepageProductCarousel";

function readViewport() {
  if (typeof window === "undefined") {
    return { width: 1280, reducedMotion: false };
  }
  return {
    width: window.innerWidth,
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

export default function HomepageProductCarousel({
  products = [],
  loading = false,
  label = "Products",
  renderCard,
}) {
  const viewportRef = useRef(null);
  const trackViewportRef = useRef(null);
  const [viewport, setViewport] = useState(readViewport);
  const [trackWidth, setTrackWidth] = useState(0);
  const visibleCount = homepageCarouselVisibleCount(viewport.width);
  const gapPx = homepageCarouselGapPx(viewport.width);
  const items = Array.isArray(products) ? products.filter(Boolean) : [];
  const canScroll = homepageCarouselCanScroll(items.length, visibleCount);
  const slides = homepageCarouselSlides(items, visibleCount);
  const startOffset = homepageCarouselCloneOffset(visibleCount, canScroll);
  const [offset, setOffset] = useState(startOffset);
  const [animate, setAnimate] = useState(true);
  const [paused, setPaused] = useState(false);
  const pointerRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    deltaX: 0,
    swiped: false,
  });
  const jumpTimerRef = useRef(0);
  const interactionTimerRef = useRef(0);

  useEffect(() => {
    const syncViewport = () => setViewport(readViewport());
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    syncViewport();
    window.addEventListener("resize", syncViewport);
    motionQuery.addEventListener?.("change", syncViewport);
    return () => {
      window.removeEventListener("resize", syncViewport);
      motionQuery.removeEventListener?.("change", syncViewport);
    };
  }, []);

  useEffect(() => {
    const node = trackViewportRef.current;
    if (!node) return undefined;
    const update = () => setTrackWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [loading, items.length, visibleCount]);

  useEffect(() => {
    setAnimate(false);
    setOffset(homepageCarouselCloneOffset(visibleCount, canScroll));
  }, [visibleCount, canScroll, items.length]);

  const pauseForInteraction = () => {
    setPaused(true);
    window.clearTimeout(interactionTimerRef.current);
    interactionTimerRef.current = window.setTimeout(resumeIfIdle, 3000);
  };

  const moveBy = (direction) => {
    if (!canScroll) return;
    pauseForInteraction();
    setAnimate(!viewport.reducedMotion);
    setOffset((current) => current + direction);
  };

  useEffect(() => {
    if (!canScroll) return undefined;
    if (offset >= items.length + visibleCount || offset < visibleCount) {
      window.clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = window.setTimeout(() => {
        setAnimate(false);
        setOffset((current) => {
          if (current >= items.length + visibleCount) return visibleCount;
          if (current < visibleCount) return items.length + current;
          return current;
        });
      }, viewport.reducedMotion ? 0 : 480);
    }
    return () => window.clearTimeout(jumpTimerRef.current);
  }, [offset, canScroll, items.length, visibleCount, viewport.reducedMotion]);

  useEffect(() => {
    if (
      !homepageCarouselShouldAutoplay({
        productCount: items.length,
        visibleCount,
        reducedMotion: viewport.reducedMotion,
        paused,
      })
    ) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      setAnimate(true);
      setOffset((current) => current + 1);
    }, HOMEPAGE_CAROUSEL_AUTOPLAY_MS);
    return () => window.clearInterval(timer);
  }, [items.length, visibleCount, viewport.reducedMotion, paused]);

  useEffect(() => {
    return () => {
      window.clearTimeout(jumpTimerRef.current);
      window.clearTimeout(interactionTimerRef.current);
    };
  }, []);

  const resumeIfIdle = () => {
    if (viewportRef.current?.matches(":hover")) return;
    setPaused(false);
  };

  const onPointerDown = (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointerRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      deltaX: 0,
      swiped: false,
    };
    setPaused(true);
  };

  const onPointerMove = (event) => {
    if (!pointerRef.current.active) return;
    const deltaX = event.clientX - pointerRef.current.startX;
    const deltaY = event.clientY - pointerRef.current.startY;
    pointerRef.current.deltaX = deltaX;
    if (
      Math.abs(deltaX) >= HOMEPAGE_CAROUSEL_SWIPE_PX &&
      Math.abs(deltaX) > Math.abs(deltaY)
    ) {
      pointerRef.current.swiped = true;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Capture is only needed after a swipe starts.
      }
    }
  };

  const onPointerUp = () => {
    if (!pointerRef.current.active) return;
    const { deltaX, swiped } = pointerRef.current;
    pointerRef.current.active = false;
    if (swiped && Math.abs(deltaX) >= HOMEPAGE_CAROUSEL_SWIPE_PX) {
      moveBy(deltaX < 0 ? 1 : -1);
    }
    window.clearTimeout(interactionTimerRef.current);
    interactionTimerRef.current = window.setTimeout(resumeIfIdle, 3000);
  };

  const onClickCapture = (event) => {
    if (!pointerRef.current.swiped) return;
    event.preventDefault();
    event.stopPropagation();
    pointerRef.current.swiped = false;
  };

  if (loading) {
    return (
      <div
        className="grid max-w-full grid-cols-2 gap-4 overflow-hidden md:grid-cols-3 md:gap-5 lg:grid-cols-5"
        aria-hidden="true"
      >
        {Array.from({ length: visibleCount }).map((_, index) => (
          <div key={index} className="rounded-2xl border border-gray-100 bg-white p-3 shadow-sm">
            <SkeletonBlock className="aspect-square w-full" />
            <SkeletonBlock className="mt-3 h-4 w-3/4" />
            <SkeletonBlock className="mt-2 h-3 w-1/2" />
            <SkeletonBlock className="mt-4 h-5 w-24" />
          </div>
        ))}
      </div>
    );
  }

  if (!items.length) {
    return null;
  }

  const cardWidth = trackWidth
    ? (trackWidth - (visibleCount - 1) * gapPx) / visibleCount
    : 0;
  const cardBasis = cardWidth ? `${cardWidth}px` : `calc((100% - ${(visibleCount - 1) * gapPx}px) / ${visibleCount})`;

  return (
    <div
      ref={viewportRef}
      className="relative max-w-full overflow-x-hidden"
      role="region"
      tabIndex={0}
      aria-roledescription="carousel"
      aria-label={label}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          resumeIfIdle();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          moveBy(1);
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          moveBy(-1);
        }
      }}
    >
      {canScroll ? (
        <div className="mb-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => moveBy(-1)}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 bg-white shadow-sm transition hover:border-[#1B332F] hover:bg-[#93C57287]"
            aria-label={`Previous ${label}`}
          >
            <img src={chevron} alt="" className="h-4 w-4 rotate-180" />
          </button>
          <button
            type="button"
            onClick={() => moveBy(1)}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 bg-white shadow-sm transition hover:border-[#1B332F] hover:bg-[#93C57287]"
            aria-label={`Next ${label}`}
          >
            <img src={chevron} alt="" className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      <div
        ref={trackViewportRef}
        className="max-w-full overflow-hidden"
        style={{ touchAction: "pan-y" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={onClickCapture}
      >
        <div
          className="flex max-w-none"
          style={{
            gap: `${gapPx}px`,
            transform: cardWidth
              ? `translateX(-${offset * (cardWidth + gapPx)}px)`
              : `translateX(calc(-${offset} * (${cardBasis} + ${gapPx}px)))`,
            transition:
              animate && !viewport.reducedMotion
                ? "transform 450ms ease-out"
                : "none",
          }}
        >
          {slides.map((product, index) => (
            <div
              key={`${product.id}-${index}`}
              className="min-w-0 shrink-0"
              style={{ flexBasis: cardBasis, width: cardBasis }}
            >
              {renderCard(product)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
