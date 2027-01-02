import React, { useEffect, useRef, useState } from "react";
import RemoteLookup from "../components/RemoteLookup";
import { getAssetUrl } from "../lib/api";
import {
  getAdminHomepageImageLibrary,
  getAdminHomepageImages,
  getAdminHomepageSections,
  saveAdminHomepageImage,
  saveAdminHomepageSection,
  uploadAdminHomepageImage,
} from "../lib/adminApi";
import {
  HOMEPAGE_SECTION_KEYS,
  HOMEPAGE_SECTION_META,
  addHomepageSectionProduct,
  assignBestsellersSlot,
  buildBestsellersSavePayload,
  canPublishBestsellersVisible,
  emptyHomepageSectionDraft,
  moveBestsellersSlot,
  removeHomepageSectionProduct,
} from "../lib/homepageBestsellersUi";
import {
  HOMEPAGE_IMAGE_ACCEPT,
  HOMEPAGE_IMAGE_SLOT_KEYS,
  HOMEPAGE_IMAGE_SLOT_META,
  applyLibraryItemToDraft,
  applyUploadedMediaToDraft,
  buildHomepageImageSavePayload,
  draftFromHomepageImageConfig,
  emptyHomepageImageDraft,
  markRestoreDefaultDraft,
  previewUrlForDraft,
  validateHomepageImageFile,
} from "../lib/homepageImagesUi";

function formatMoney(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `₹${amount.toLocaleString("en-IN")}`;
}

function createEmptyProductDrafts() {
  return Object.fromEntries(
    HOMEPAGE_SECTION_KEYS.map((key) => [key, emptyHomepageSectionDraft({ key })])
  );
}

function createEmptyImageDrafts() {
  return Object.fromEntries(
    HOMEPAGE_IMAGE_SLOT_KEYS.map((key) => [key, emptyHomepageImageDraft(key)])
  );
}

const IMAGE_TAB_SET = new Set(HOMEPAGE_IMAGE_SLOT_KEYS);

export default function HomepageManagement() {
  const [activeKey, setActiveKey] = useState("bestsellers");
  const [productDrafts, setProductDrafts] = useState(createEmptyProductDrafts);
  const [imageDrafts, setImageDrafts] = useState(createEmptyImageDrafts);
  const [libraryItems, setLibraryItems] = useState([]);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [dragIndex, setDragIndex] = useState(null);
  const [browseCategories, setBrowseCategories] = useState([]);
  const [browseCategoryQuery, setBrowseCategoryQuery] = useState("");
  const scrollYRef = useRef(0);
  const fileInputRef = useRef(null);

  const isImageTab = IMAGE_TAB_SET.has(activeKey);
  const activeProductDraft =
    productDrafts[activeKey] || emptyHomepageSectionDraft({ key: activeKey });
  const activeImageDraft = imageDrafts[activeKey] || emptyHomepageImageDraft(activeKey);
  const activeProductMeta = HOMEPAGE_SECTION_META[activeKey];
  const activeImageMeta = HOMEPAGE_IMAGE_SLOT_META[activeKey];

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const [sectionsPayload, imagesPayload] = await Promise.all([
        getAdminHomepageSections(),
        getAdminHomepageImages(),
      ]);
      const nextProducts = createEmptyProductDrafts();
      setBrowseCategories(Array.isArray(sectionsPayload?.browseCategories) ? sectionsPayload.browseCategories : []);
      for (const key of HOMEPAGE_SECTION_KEYS) {
        const config = sectionsPayload?.sections?.[key] || {};
        nextProducts[key] = emptyHomepageSectionDraft({ ...config, key });
      }
      const nextImages = createEmptyImageDrafts();
      for (const key of HOMEPAGE_IMAGE_SLOT_KEYS) {
        nextImages[key] = draftFromHomepageImageConfig(imagesPayload?.images?.[key] || {}, key);
      }
      setProductDrafts(nextProducts);
      setImageDrafts(nextImages);
    } catch (loadError) {
      setError(loadError.message || "Unable to load homepage management.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!isImageTab) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLibraryLoading(true);
      try {
        const payload = await getAdminHomepageImageLibrary({
          slot: activeKey,
          q: libraryQuery,
          limit: 36,
        });
        if (!cancelled) setLibraryItems(payload?.items || []);
      } catch {
        if (!cancelled) setLibraryItems([]);
      } finally {
        if (!cancelled) setLibraryLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeKey, isImageTab, libraryQuery]);

  const showToast = (text, isError = false) => {
    if (isError) setError(text);
    else setMessage(text);
    window.setTimeout(() => {
      setMessage("");
      if (isError) setError("");
    }, 4000);
  };

  const rememberScroll = () => {
    scrollYRef.current = window.scrollY || 0;
  };

  const restoreScroll = () => {
    window.requestAnimationFrame(() => {
      window.scrollTo(0, scrollYRef.current || 0);
    });
  };

  const switchTab = (key) => {
    rememberScroll();
    setActiveKey(key);
    window.requestAnimationFrame(() => restoreScroll());
  };

  const patchProductDraft = (updater) => {
    setProductDrafts((current) => {
      const previous = current[activeKey] || emptyHomepageSectionDraft({ key: activeKey });
      const patched = typeof updater === "function" ? updater(previous) : { ...previous, ...updater };
      return {
        ...current,
        [activeKey]: { ...patched, dirty: true },
      };
    });
  };

  const patchImageDraft = (updater) => {
    setImageDrafts((current) => {
      const previous = current[activeKey] || emptyHomepageImageDraft(activeKey);
      const patched = typeof updater === "function" ? updater(previous) : { ...previous, ...updater };
      return {
        ...current,
        [activeKey]: { ...patched, dirty: true },
      };
    });
  };

  const onAddProduct = (option) => {
    if (!option) return;
    try {
      const product = {
        id: Number(option.id || String(option.value || "").split(":").pop()),
        label: option.label,
        name: option.label,
        subtitle: option.subtitle,
        sku: option.sku || "",
        image: option.image || "",
        price: option.price,
        brandName: option.brandName || option.brand_name || "",
        categoryName: option.categoryName || option.category_name || "",
        categoryId: option.categoryId || option.category_id || null,
      };
      patchProductDraft((draft) => ({
        ...draft,
        slots: addHomepageSectionProduct(draft.slots, product, activeProductMeta.title),
      }));
      setError("");
    } catch (assignError) {
      showToast(assignError.message || "Unable to add product", true);
    }
  };

  const onAssign = (index, option) => {
    try {
      if (!option) {
        patchProductDraft((draft) => ({
          ...draft,
          slots: removeHomepageSectionProduct(draft.slots, index),
        }));
        return;
      }
      const product = {
        id: Number(option.id || String(option.value || "").split(":").pop()),
        label: option.label,
        name: option.label,
        subtitle: option.subtitle,
        sku: option.sku || "",
        image: option.image || "",
        price: option.price,
        brandName: option.brandName || option.brand_name || "",
        categoryName: option.categoryName || option.category_name || "",
        categoryId: option.categoryId || option.category_id || null,
      };
      patchProductDraft((draft) => ({
        ...draft,
        slots: assignBestsellersSlot(draft.slots, index, product, activeProductMeta.title),
      }));
      setError("");
    } catch (assignError) {
      showToast(assignError.message || "Unable to assign product", true);
    }
  };

  const onMove = (index, direction) => {
    patchProductDraft((draft) => ({
      ...draft,
      slots: moveBestsellersSlot(draft.slots, index, index + direction),
    }));
  };

  const onDrop = (targetIndex) => {
    if (dragIndex == null || dragIndex === targetIndex) return;
    patchProductDraft((draft) => ({
      ...draft,
      slots: moveBestsellersSlot(draft.slots, dragIndex, targetIndex),
    }));
    setDragIndex(null);
  };

  const onSaveProduct = async () => {
    if (!canPublishBestsellersVisible(activeProductDraft.slots, activeProductDraft.visible)) {
      showToast(
        "Select at least one unique active product before publishing a visible section.",
        true
      );
      return;
    }
    rememberScroll();
    setSaving(true);
    setError("");
    try {
      const saved = await saveAdminHomepageSection(
        activeKey,
        buildBestsellersSavePayload(
          activeProductDraft.slots,
          activeProductDraft.visible,
          activeProductDraft.browseCategoryIds,
          {
            browseCollectionSlug:
              activeKey === "bestsellers"
                ? activeProductDraft.browseCollectionSlug || "our-bestsellers"
                : activeProductDraft.browseCollectionSlug || null,
          }
        )
      );
      setProductDrafts((current) => ({
        ...current,
        [activeKey]: emptyHomepageSectionDraft({ ...saved, key: activeKey }),
      }));
      showToast(saved.message || `${activeProductMeta.title} published.`);
      restoreScroll();
    } catch (saveError) {
      showToast(saveError.message || `Unable to save ${activeProductMeta.title}.`, true);
      restoreScroll();
    } finally {
      setSaving(false);
    }
  };

  const revokePreview = (draft) => {
    if (draft?.previewObjectUrl) {
      try {
        URL.revokeObjectURL(draft.previewObjectUrl);
      } catch {
        /* ignore */
      }
    }
  };

  const onPickFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const validationError = validateHomepageImageFile(file);
    if (validationError) {
      showToast(validationError, true);
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    patchImageDraft((draft) => {
      revokePreview(draft);
      return {
        ...draft,
        previewObjectUrl: objectUrl,
        dirty: true,
      };
    });
    setUploading(true);
    setError("");
    rememberScroll();
    try {
      const media = await uploadAdminHomepageImage(activeKey, file);
      patchImageDraft((draft) => {
        revokePreview(draft);
        return {
          ...applyUploadedMediaToDraft(draft, media),
          previewObjectUrl: null,
        };
      });
      showToast("Image uploaded — preview ready. Save & publish to apply on the storefront.");
      restoreScroll();
    } catch (uploadError) {
      showToast(uploadError.message || "Unable to upload image.", true);
      restoreScroll();
    } finally {
      setUploading(false);
    }
  };

  const onSelectLibrary = (item) => {
    patchImageDraft((draft) => applyLibraryItemToDraft(draft, item));
  };

  const onRestoreDefault = () => {
    patchImageDraft((draft) => {
      revokePreview(draft);
      return { ...markRestoreDefaultDraft(draft), previewObjectUrl: null };
    });
  };

  const onSaveImage = async () => {
    rememberScroll();
    setSaving(true);
    setError("");
    try {
      const saved = await saveAdminHomepageImage(
        activeKey,
        buildHomepageImageSavePayload(activeImageDraft)
      );
      setImageDrafts((current) => {
        const previous = current[activeKey];
        revokePreview(previous);
        return {
          ...current,
          [activeKey]: draftFromHomepageImageConfig(saved, activeKey),
        };
      });
      showToast(saved.message || `${activeImageMeta.title} published.`);
      restoreScroll();
    } catch (saveError) {
      showToast(saveError.message || `Unable to save ${activeImageMeta.title}.`, true);
      restoreScroll();
    } finally {
      setSaving(false);
    }
  };

  const previewSrc = isImageTab
    ? previewUrlForDraft(
        activeImageDraft,
        activeImageDraft.publishedUrl ||
          (activeImageDraft.isDefault || activeImageDraft.restoreDefault
            ? null
            : null)
      )
    : null;

  const displayPreview =
    previewSrc ||
    (activeImageDraft?.isDefault || activeImageDraft?.restoreDefault
      ? null
      : activeImageDraft?.publishedUrl);

  return (
    <main className="min-h-screen bg-[#F8F6F2] p-4 md:p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8A541E]">
            Website Management
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-[#242414]">Homepage Management</h1>
          <p className="mt-1 text-sm text-gray-500">
            Curate product sections and homepage images independently. Saving one tab does not
            change the others. Open customer sessions are not force-refreshed.
          </p>
        </div>

        {(message || error) && (
          <p
            className={`rounded-xl px-4 py-3 text-sm ${
              error ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800"
            }`}
          >
            {error || message}
          </p>
        )}

        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
            Product sections
          </p>
          <div className="flex flex-wrap gap-2">
            {HOMEPAGE_SECTION_KEYS.map((key) => {
              const meta = HOMEPAGE_SECTION_META[key];
              const draft = productDrafts[key];
              const selected = key === activeKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => switchTab(key)}
                  className={`rounded-full border px-3 py-2 text-left text-sm transition ${
                    selected
                      ? "border-[#1B332F] bg-[#1B332F] text-white"
                      : "border-[#E6D7BF] bg-white text-[#242414] hover:border-[#1B332F]"
                  }`}
                >
                  <span className="font-medium">{meta.title}</span>
                  {draft?.dirty ? (
                    <span className={`ml-2 text-xs ${selected ? "text-amber-200" : "text-amber-700"}`}>
                      unsaved
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Images</p>
          <div className="flex flex-wrap gap-2">
            {HOMEPAGE_IMAGE_SLOT_KEYS.map((key) => {
              const meta = HOMEPAGE_IMAGE_SLOT_META[key];
              const draft = imageDrafts[key];
              const selected = key === activeKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => switchTab(key)}
                  className={`rounded-full border px-3 py-2 text-left text-sm transition ${
                    selected
                      ? "border-[#1B332F] bg-[#1B332F] text-white"
                      : "border-[#E6D7BF] bg-white text-[#242414] hover:border-[#1B332F]"
                  }`}
                >
                  <span className="font-medium">{meta.title}</span>
                  {draft?.dirty ? (
                    <span className={`ml-2 text-xs ${selected ? "text-amber-200" : "text-amber-700"}`}>
                      unsaved
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        {isImageTab ? (
          <section className="rounded-2xl border border-[#E6D7BF] bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[#242414]">{activeImageMeta.title}</h2>
                <p className="mt-1 text-sm text-gray-500">{activeImageMeta.blurb}</p>
                <p className="mt-2 text-xs text-gray-500">
                  Recommended:{" "}
                  {activeImageDraft.recommended?.label || activeImageMeta.recommendedLabel}. JPG,
                  JPEG, PNG, WebP · max 5 MB.
                </p>
              </div>
              <span
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  activeImageDraft.isDefault && !activeImageDraft.dirty
                    ? "bg-gray-100 text-gray-600"
                    : "bg-emerald-50 text-emerald-800"
                }`}
              >
                {activeImageDraft.restoreDefault
                  ? "Will restore default"
                  : activeImageDraft.isDefault && !activeImageDraft.draftUrl
                    ? "Using original default"
                    : "Custom image ready"}
              </span>
            </div>

            {loading ? (
              <p className="mt-6 text-sm text-gray-500">Loading image configuration…</p>
            ) : (
              <div className="mt-6 grid gap-6 md:grid-cols-[1.1fr_0.9fr]">
                <div className="space-y-4">
                  <div className="overflow-hidden rounded-2xl border border-gray-200 bg-[#FBF9F5]">
                    {displayPreview || activeImageDraft.previewObjectUrl ? (
                      <img
                        src={getAssetUrl(
                          activeImageDraft.previewObjectUrl || displayPreview
                        )}
                        alt={`${activeImageMeta.title} preview`}
                        className={`w-full object-cover ${
                          activeKey === "hero-banner"
                            ? "h-56 md:h-72"
                            : "mx-auto h-56 max-w-sm md:h-64"
                        }`}
                      />
                    ) : (
                      <div className="flex h-56 flex-col items-center justify-center gap-2 px-4 text-center md:h-72">
                        <p className="text-sm font-medium text-[#242414]">Original default image</p>
                        <p className="text-xs text-gray-500">
                          {activeImageDraft.recommended?.aspectHint ||
                            "Storefront will keep the built-in asset until you publish a custom image."}
                        </p>
                        <p className="text-[11px] text-gray-400">
                          Default: {activeKey === "hero-banner" ? "a2.webp" : "curated.webp"}
                        </p>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={uploading || saving}
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-lg bg-[#1B332F] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
                    >
                      {uploading ? "Uploading…" : "Upload from computer"}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={onRestoreDefault}
                      className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm disabled:opacity-60"
                    >
                      Restore original default
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={HOMEPAGE_IMAGE_ACCEPT}
                      className="hidden"
                      onChange={onPickFile}
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-[#242414]">Media library</h3>
                    <input
                      type="search"
                      value={libraryQuery}
                      onChange={(event) => setLibraryQuery(event.target.value)}
                      placeholder="Search URLs / folders"
                      className="w-44 rounded-lg border border-gray-200 px-2 py-1 text-xs"
                    />
                  </div>
                  <p className="text-xs text-gray-500">
                    Select an existing uploaded image when available. Shared catalog product images
                    are not deleted when you replace or restore.
                  </p>
                  <div className="max-h-80 space-y-2 overflow-y-auto rounded-xl border border-gray-200 bg-[#FBF9F5] p-2">
                    {libraryLoading ? (
                      <p className="p-3 text-xs text-gray-500">Loading library…</p>
                    ) : libraryItems.length === 0 ? (
                      <p className="p-3 text-xs text-gray-500">
                        No library images yet. Upload from computer to add one.
                      </p>
                    ) : (
                      libraryItems.map((item) => {
                        const selected = activeImageDraft.draftUrl === item.url;
                        return (
                          <button
                            key={item.id || item.url}
                            type="button"
                            onClick={() => onSelectLibrary(item)}
                            className={`flex w-full items-center gap-3 rounded-lg border px-2 py-2 text-left transition ${
                              selected
                                ? "border-[#1B332F] bg-white"
                                : "border-transparent hover:border-gray-300 hover:bg-white"
                            }`}
                          >
                            <img
                              src={getAssetUrl(item.url)}
                              alt=""
                              className="h-12 w-12 rounded object-cover"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-[#242414]">
                                {item.folder || "media"}
                              </span>
                              <span className="block truncate text-[11px] text-gray-500">
                                {item.width && item.height
                                  ? `${item.width}×${item.height}`
                                  : "dimensions n/a"}
                              </span>
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
              <p className="text-xs text-gray-500">
                Preview applies after upload or library select. Save & publish writes only this image
                slot. Product section selections are untouched.
              </p>
              <button
                type="button"
                disabled={saving || loading || uploading || !activeImageDraft.dirty}
                onClick={onSaveImage}
                className="rounded-lg bg-[#A68B5B] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                {saving ? "Saving…" : `Save & publish ${activeImageMeta.title}`}
              </button>
            </div>
          </section>
        ) : (
          <section className="rounded-2xl border border-[#E6D7BF] bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[#242414]">{activeProductMeta.title}</h2>
                <p className="mt-1 text-sm text-gray-500">{activeProductMeta.blurb}</p>
              </div>
              <label className="flex items-center gap-2 rounded-full border border-gray-200 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={Boolean(activeProductDraft.visible)}
                  onChange={(event) =>
                    patchProductDraft((draft) => ({ ...draft, visible: event.target.checked }))
                  }
                />
                Show on homepage
              </label>
            </div>

            {loading ? (
              <p className="mt-6 text-sm text-gray-500">Loading homepage sections…</p>
            ) : (
              <div className="mt-6 space-y-4">
                <div className="rounded-xl border border-[#E6D7BF] bg-[#FBF9F5] p-4">
                  <h3 className="text-sm font-semibold text-[#242414]">Browse All category mapping</h3>
                  <p className="mt-1 text-xs text-gray-500">
                    Select one or more Manage Categories roots. Browse All opens the union of those trees
                    (descendants included; overlapping products counted once). Our Bestsellers uses the
                    curated collection listing instead of a category tree.
                  </p>
                  {activeKey === "bestsellers" ? (
                    <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                      Browse All →{" "}
                      <span className="font-medium">
                        /collections/{activeProductDraft.browseCollectionSlug || "our-bestsellers"}
                      </span>
                      . Product slots stay independent of category restrictions.
                    </p>
                  ) : (
                    <>
                      <input
                        type="search"
                        value={browseCategoryQuery}
                        onChange={(event) => setBrowseCategoryQuery(event.target.value)}
                        placeholder="Search categories…"
                        className="mt-3 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
                      />
                      <div className="mt-2 max-h-48 space-y-1 overflow-auto rounded-lg border border-gray-200 bg-white p-2">
                        {browseCategories
                          .filter((category) => {
                            const q = browseCategoryQuery.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              String(category.name || "").toLowerCase().includes(q) ||
                              String(category.path || "").toLowerCase().includes(q) ||
                              String(category.id).includes(q)
                            );
                          })
                          .slice(0, 200)
                          .map((category) => {
                            const checked = (activeProductDraft.browseCategoryIds || []).includes(
                              Number(category.id)
                            );
                            return (
                              <label
                                key={category.id}
                                className="flex cursor-pointer items-start gap-2 rounded px-2 py-1 text-xs hover:bg-amber-50"
                              >
                                <input
                                  type="checkbox"
                                  className="mt-0.5"
                                  checked={checked}
                                  onChange={() => {
                                    patchProductDraft((draft) => {
                                      const current = Array.isArray(draft.browseCategoryIds)
                                        ? draft.browseCategoryIds.map(Number)
                                        : [];
                                      const id = Number(category.id);
                                      const next = checked
                                        ? current.filter((value) => value !== id)
                                        : [...current, id];
                                      return {
                                        ...draft,
                                        browseCategoryIds: next,
                                        browseCategoryId: next.length ? next[0] : null,
                                        dirty: true,
                                      };
                                    });
                                  }}
                                />
                                <span>
                                  <span className="font-medium text-gray-900">
                                    {category.path || category.name}
                                  </span>
                                  <span className="text-gray-500"> #{category.id}</span>
                                </span>
                              </label>
                            );
                          })}
                      </div>
                      {(activeProductDraft.browseCategoryIds || []).length ? (
                        <p className="mt-2 text-xs text-gray-600">
                          Selected{" "}
                          <span className="font-medium">
                            {(activeProductDraft.browseCategoryIds || []).length} categor
                            {(activeProductDraft.browseCategoryIds || []).length === 1 ? "y" : "ies"}
                          </span>
                          {activeProductDraft.matchingProductCount != null
                            ? ` · ${activeProductDraft.matchingProductCount} active products in union`
                            : ""}
                          {activeProductDraft.browseUrl
                            ? ` · Browse All ${activeProductDraft.browseUrl}`
                            : ""}
                        </p>
                      ) : (
                        <p className="mt-2 text-xs text-amber-800">
                          Select at least one category so Browse All and product search stay scoped.
                        </p>
                      )}
                    </>
                  )}
                  {Array.isArray(activeProductDraft.scopeMismatches) &&
                  activeProductDraft.scopeMismatches.length > 0 ? (
                    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      <p className="font-semibold">
                        {activeProductDraft.scopeMismatches.length} selected slot product(s) are outside this
                        category scope (not auto-changed — use Replace):
                      </p>
                      <ul className="mt-1 list-disc pl-4">
                        {activeProductDraft.scopeMismatches.slice(0, 8).map((row) => (
                          <li key={row.productId}>
                            #{row.productId} {row.name} — currently {row.currentCategoryName || "unassigned"}
                          </li>
                        ))}
                      </ul>
                      {Array.isArray(activeProductDraft.replacementSuggestions) &&
                      activeProductDraft.replacementSuggestions.length > 0 ? (
                        <div className="mt-3 space-y-2">
                          <p className="font-semibold">Suggested eligible replacements</p>
                          {activeProductDraft.replacementSuggestions.slice(0, 6).map((suggestion) => (
                            <div
                              key={suggestion.productId}
                              className="flex items-center gap-2 rounded border border-amber-100 bg-white px-2 py-1"
                            >
                              <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded bg-gray-50">
                                {suggestion.image ? (
                                  <img
                                    src={getAssetUrl(suggestion.image)}
                                    alt=""
                                    className="h-full w-full object-contain"
                                  />
                                ) : (
                                  <span className="text-[10px] text-gray-400">No img</span>
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium text-gray-900">{suggestion.name}</p>
                                <p className="truncate text-[11px] text-gray-500">
                                  {suggestion.sku} · {suggestion.categoryName || "—"} ·{" "}
                                  {suggestion.brandName || "—"}
                                </p>
                              </div>
                              <button
                                type="button"
                                className="rounded border border-amber-300 px-2 py-1 text-[11px] font-semibold text-amber-900"
                                onClick={() => {
                                  const mismatchIndex = activeProductDraft.slots.findIndex((slot) =>
                                    Number(slot.productId) === Number(activeProductDraft.scopeMismatches[0]?.productId)
                                  );
                                  const targetIndex =
                                    mismatchIndex >= 0
                                      ? mismatchIndex
                                      : activeProductDraft.slots.findIndex((slot) =>
                                          activeProductDraft.scopeMismatches.some(
                                            (row) => Number(row.productId) === Number(slot.productId)
                                          )
                                        );
                                  if (targetIndex < 0) return;
                                  onAssign(targetIndex, {
                                    id: suggestion.productId,
                                    label: suggestion.name,
                                    sku: suggestion.sku,
                                    image: suggestion.image,
                                    brandName: suggestion.brandName,
                                    categoryName: suggestion.categoryName,
                                    categoryId: suggestion.categoryId,
                                  });
                                }}
                              >
                                Replace first mismatch
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <div className="rounded-xl border border-dashed border-gray-200 bg-white p-4">
                  <p className="mb-2 text-sm font-semibold text-[#242414]">Add product</p>
                  <RemoteLookup
                    type="products"
                    catalog="website"
                    status="Active"
                    categoryIds={
                      activeKey === "bestsellers"
                        ? null
                        : activeProductDraft.browseCategoryIds || []
                    }
                    value={null}
                    onChange={onAddProduct}
                    placeholder={
                      activeKey === "bestsellers"
                        ? "Search product name, SKU, or brand"
                        : (activeProductDraft.browseCategoryIds || []).length
                          ? "Search in mapped categories (name, SKU, brand)"
                          : "Select category mapping first, then search"
                    }
                    disabled={
                      activeKey !== "bestsellers" &&
                      !(activeProductDraft.browseCategoryIds || []).length
                    }
                  />
                </div>
                {!activeProductDraft.slots.length ? (
                  <p className="text-sm text-gray-500">No products selected for this section.</p>
                ) : null}
                {activeProductDraft.slots.map((slot, index) => (
                  <article
                    key={`${activeKey}-${slot.position}`}
                    draggable
                    onDragStart={() => setDragIndex(index)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => onDrop(index)}
                    className="grid gap-4 rounded-xl border border-gray-200 bg-[#FBF9F5] p-4 md:grid-cols-[88px_1fr_auto]"
                  >
                    <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-lg bg-white">
                      {slot.product?.image ? (
                        <img
                          src={getAssetUrl(slot.product.image)}
                          alt=""
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <span className="text-xs text-gray-400">Slot {slot.position}</span>
                      )}
                    </div>
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-[#1B332F] px-2 py-0.5 text-xs font-semibold text-white">
                          #{slot.position}
                        </span>
                        {slot.product ? (
                          <p className="truncate text-sm font-semibold text-[#242414]">
                            {slot.product.name}
                          </p>
                        ) : (
                          <p className="text-sm text-gray-500">No product selected</p>
                        )}
                      </div>
                      {slot.product && (
                        <p className="text-xs text-gray-500">
                          SKU {slot.product.sku || "—"} · {slot.product.brandName || "No brand"} ·{" "}
                          {formatMoney(slot.product.price)}
                        </p>
                      )}
                      <RemoteLookup
                        type="products"
                        catalog="website"
                        status="Active"
                        categoryIds={
                          activeKey === "bestsellers"
                            ? null
                            : activeProductDraft.browseCategoryIds || []
                        }
                        value={
                          slot.product
                            ? {
                                value: slot.product.id,
                                label: slot.product.name,
                                subtitle: slot.product.sku,
                              }
                            : null
                        }
                        onChange={(option) => onAssign(index, option)}
                        placeholder={
                          activeKey === "bestsellers"
                            ? "Search product name, SKU, or brand"
                            : (activeProductDraft.browseCategoryIds || []).length
                              ? "Search in mapped categories (name, SKU, brand)"
                              : "Select category mapping first, then search"
                        }
                        disabled={
                          activeKey !== "bestsellers" &&
                          !(activeProductDraft.browseCategoryIds || []).length
                        }
                      />
                      {Array.isArray(activeProductDraft.scopeMismatches) &&
                      activeProductDraft.scopeMismatches.some(
                        (row) => Number(row.productId) === Number(slot.productId)
                      ) ? (
                        <p className="text-xs font-medium text-amber-800">
                          Outside mapped category scope — replace before Save & Publish.
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 md:flex-col md:items-stretch">
                      <button
                        type="button"
                        onClick={() => onAssign(index, null)}
                        className="rounded-lg border bg-white px-3 py-2 text-xs"
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => onMove(index, -1)}
                        className="rounded-lg border bg-white px-3 py-2 text-xs disabled:opacity-40"
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        disabled={index === activeProductDraft.slots.length - 1}
                        onClick={() => onMove(index, 1)}
                        className="rounded-lg border bg-white px-3 py-2 text-xs disabled:opacity-40"
                      >
                        Move down
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
              <p className="text-xs text-gray-500">
                Publishing a visible section requires at least one unique active product.
                Hidden sections can be saved with no products. Other sections keep their drafts.
              </p>
              <button
                type="button"
                disabled={saving || loading}
                onClick={onSaveProduct}
                className="rounded-lg bg-[#A68B5B] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                {saving ? "Saving…" : `Save & publish ${activeProductMeta.title}`}
              </button>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
