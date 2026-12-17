import React, { useEffect, useState } from "react";
import RemoteLookup from "../components/RemoteLookup";
import { getAssetUrl } from "../lib/api";
import {
  getAdminHomepageSections,
  saveAdminHomepageSection,
} from "../lib/adminApi";
import {
  BESTSELLERS_SLOT_COUNT,
  HOMEPAGE_SECTION_KEYS,
  HOMEPAGE_SECTION_META,
  assignBestsellersSlot,
  buildBestsellersSavePayload,
  canPublishBestsellersVisible,
  emptyHomepageSectionDraft,
  moveBestsellersSlot,
  slotsFromConfig,
} from "../lib/homepageBestsellersUi";

function formatMoney(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `₹${amount.toLocaleString("en-IN")}`;
}

function createEmptyDrafts() {
  return Object.fromEntries(
    HOMEPAGE_SECTION_KEYS.map((key) => [key, emptyHomepageSectionDraft({ key })])
  );
}

export default function HomepageManagement() {
  const [activeKey, setActiveKey] = useState("bestsellers");
  const [drafts, setDrafts] = useState(createEmptyDrafts);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [dragIndex, setDragIndex] = useState(null);

  const activeDraft = drafts[activeKey] || emptyHomepageSectionDraft({ key: activeKey });
  const activeMeta = HOMEPAGE_SECTION_META[activeKey];

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const payload = await getAdminHomepageSections();
      const next = createEmptyDrafts();
      for (const key of HOMEPAGE_SECTION_KEYS) {
        const config = payload?.sections?.[key] || {};
        next[key] = {
          key,
          visible: Boolean(config.visible),
          slots: slotsFromConfig(config),
          dirty: false,
          loaded: true,
        };
      }
      setDrafts(next);
    } catch (loadError) {
      setError(loadError.message || "Unable to load homepage sections.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const showToast = (text, isError = false) => {
    if (isError) setError(text);
    else setMessage(text);
    window.setTimeout(() => {
      setMessage("");
      if (isError) setError("");
    }, 4000);
  };

  const patchActiveDraft = (updater) => {
    setDrafts((current) => {
      const previous = current[activeKey] || emptyHomepageSectionDraft({ key: activeKey });
      const patched = typeof updater === "function" ? updater(previous) : { ...previous, ...updater };
      return {
        ...current,
        [activeKey]: { ...patched, dirty: true },
      };
    });
  };

  const onAssign = (index, option) => {
    try {
      if (!option) {
        patchActiveDraft((draft) => ({
          ...draft,
          slots: assignBestsellersSlot(draft.slots, index, null, activeMeta.title),
        }));
        return;
      }
      const product = {
        id: Number(option.id),
        label: option.label,
        name: option.label,
        subtitle: option.subtitle,
        sku: option.sku || "",
        image: option.image || "",
        price: option.price,
        brandName: option.brandName,
      };
      patchActiveDraft((draft) => ({
        ...draft,
        slots: assignBestsellersSlot(draft.slots, index, product, activeMeta.title),
      }));
      setError("");
    } catch (assignError) {
      showToast(assignError.message || "Unable to assign product", true);
    }
  };

  const onMove = (index, direction) => {
    patchActiveDraft((draft) => ({
      ...draft,
      slots: moveBestsellersSlot(draft.slots, index, index + direction),
    }));
  };

  const onDrop = (targetIndex) => {
    if (dragIndex == null || dragIndex === targetIndex) return;
    patchActiveDraft((draft) => ({
      ...draft,
      slots: moveBestsellersSlot(draft.slots, dragIndex, targetIndex),
    }));
    setDragIndex(null);
  };

  const onSave = async () => {
    if (!canPublishBestsellersVisible(activeDraft.slots, activeDraft.visible)) {
      showToast(
        `Select exactly ${BESTSELLERS_SLOT_COUNT} unique active products before publishing a visible section.`,
        true
      );
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await saveAdminHomepageSection(
        activeKey,
        buildBestsellersSavePayload(activeDraft.slots, activeDraft.visible)
      );
      setDrafts((current) => ({
        ...current,
        [activeKey]: {
          key: activeKey,
          visible: Boolean(saved.visible),
          slots: slotsFromConfig(saved),
          dirty: false,
          loaded: true,
        },
      }));
      showToast(saved.message || `${activeMeta.title} published.`);
    } catch (saveError) {
      showToast(saveError.message || `Unable to save ${activeMeta.title}.`, true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#F8F6F2] p-4 md:p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8A541E]">
            Website Management
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-[#242414]">Homepage Management</h1>
          <p className="mt-1 text-sm text-gray-500">
            Curate four independent homepage product sections. Saving one section does not change
            the others. Open customer sessions are not force-refreshed.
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

        <div className="flex flex-wrap gap-2">
          {HOMEPAGE_SECTION_KEYS.map((key) => {
            const meta = HOMEPAGE_SECTION_META[key];
            const draft = drafts[key];
            const selected = key === activeKey;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveKey(key)}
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

        <section className="rounded-2xl border border-[#E6D7BF] bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-[#242414]">{activeMeta.title}</h2>
              <p className="mt-1 text-sm text-gray-500">{activeMeta.blurb}</p>
            </div>
            <label className="flex items-center gap-2 rounded-full border border-gray-200 px-3 py-2 text-sm">
              <input
                type="checkbox"
                checked={Boolean(activeDraft.visible)}
                onChange={(event) =>
                  patchActiveDraft((draft) => ({ ...draft, visible: event.target.checked }))
                }
              />
              Show on homepage
            </label>
          </div>

          {loading ? (
            <p className="mt-6 text-sm text-gray-500">Loading homepage sections…</p>
          ) : (
            <div className="mt-6 space-y-4">
              {activeDraft.slots.map((slot, index) => (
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
                      placeholder="Search product name, SKU, or brand"
                    />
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
                      disabled={index === activeDraft.slots.length - 1}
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
              Publishing a visible section requires {BESTSELLERS_SLOT_COUNT} unique active products.
              Hidden sections can be saved with fewer slots. Other sections keep their drafts.
            </p>
            <button
              type="button"
              disabled={saving || loading}
              onClick={onSave}
              className="rounded-lg bg-[#A68B5B] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
            >
              {saving ? "Saving…" : `Save & publish ${activeMeta.title}`}
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}
