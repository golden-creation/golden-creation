import React, { useEffect, useMemo, useState } from "react";
import RemoteLookup from "../components/RemoteLookup";
import {
  createAdminMenu,
  deleteAdminMenu,
  duplicateAdminMenu,
  getAdminMenuBrands,
  getAdminMenuReferences,
  getAdminMenus,
  reorderAdminMenus,
  restoreAdminMenu,
  updateAdminMenu,
  updateAdminMenuBrands,
  uploadAdminMedia,
} from "../lib/adminApi";
import {
  addBrandMembership,
  filterBrandChoices,
  moveBrandMembership,
  removeBrandMembership,
  sortMembershipsForDisplay,
  updateBrandMembership,
} from "../lib/menuBrandManagement";
import useEditorScroll from "../hooks/useEditorScroll";

const emptyForm = {
  id: "",
  title: "",
  type: "custom",
  referenceId: "",
  url: "",
  icon: "",
  image: "",
  parentId: "",
  megaMenu: false,
  sortOrder: 0,
  visibility: "Visible",
  dropdownDisplay: "direct",
  dataSource: "catalog",
  sourceIds: [],
  brandLanding: "complete",
};

const DROPDOWN_OPTIONS = [
  ["brands", "Brands"],
  ["categories", "Categories and Subcategories"],
  ["brands_and_categories", "Brands and Categories"],
  ["custom_links", "Custom Links"],
  ["direct", "Direct Link without dropdown"],
];

const SOURCE_OPTIONS = [
  ["catalog", "Entire active catalog"],
  ["categories", "One or multiple selected categories"],
  ["brands", "One or multiple selected brands"],
  ["collection", "Selected collection"],
  ["custom", "Existing custom links"],
];

function descendantMenuIds(menus, id) {
  const blocked = new Set([Number(id)]);
  let changed = true;
  while (changed) {
    changed = false;
    menus.forEach((menu) => {
      if (blocked.has(Number(menu.parent_id)) && !blocked.has(Number(menu.id))) {
        blocked.add(Number(menu.id));
        changed = true;
      }
    });
  }
  return blocked;
}

function isBrandDropdownPreview(item) {
  const display = String(item?.dropdown_display || "").toLowerCase();
  if (display === "brands" || display === "brands_and_categories") return true;
  if (display === "categories" || display === "custom_links" || display === "direct") return false;
  if (!item?.mega_menu) return false;
  const url = String(item.url || "").replace(/\/+$/, "").toLowerCase();
  return url === "/brands" || url === "/branded-pens";
}

function isCategoryLinkedMenu(item) {
  // Persisted category menus + virtual merge children only — not title-covered custom links.
  return (
    String(item?.type || "").toLowerCase() === "category" ||
    String(item?.id || "").startsWith("category-")
  );
}

function MenuManagement() {
  const [menus, setMenus] = useState([]);
  const [tree, setTree] = useState([]);
  const [previewTree, setPreviewTree] = useState([]);
  const [sourceQuery, setSourceQuery] = useState("");
  const [deletedMenus, setDeletedMenus] = useState([]);
  const [references, setReferences] = useState({ categories: [], collections: [], brands: [], pages: [] });
  const [form, setForm] = useState(emptyForm);
  const [linkedItem, setLinkedItem] = useState(null);
  const [dragId, setDragId] = useState(null);
  const [toast, setToast] = useState("");
  const [loading, setLoading] = useState(true);
  const [brandQuery, setBrandQuery] = useState("");
  const [brandSortMode, setBrandSortMode] = useState("alphabetical");
  const [brandMemberships, setBrandMemberships] = useState([]);
  const [availableBrands, setAvailableBrands] = useState([]);
  const [brandCurated, setBrandCurated] = useState(false);
  const [brandSaving, setBrandSaving] = useState(false);
  const { editorRef, scrollToEditor } = useEditorScroll();

  const showToast = (message) => {
    setToast(message);
    setTimeout(() => setToast(""), 2400);
  };

  const loadMenus = async ({ preserveScroll = false } = {}) => {
    const scrollY = preserveScroll ? window.scrollY || 0 : null;
    let menuData;
    setLoading(true);
    try {
      const [menuData, referenceData] = await Promise.all([
        getAdminMenus({ includeDeleted: true }),
        getAdminMenuReferences(),
      ]);
      setMenus(menuData.menus || []);
      setTree(menuData.tree || []);
      setPreviewTree(menuData.previewTree || menuData.tree || []);
      setDeletedMenus(menuData.deleted || []);
      setReferences(referenceData || references);
      if (menuData.categorySync?.created?.length) {
        showToast(
          `Synced ${menuData.categorySync.created.length} new category-linked menu item(s) from Manage Categories.`
        );
      }
    } catch (error) {
      showToast(error.message || "Unable to load menus");
    } finally {
      setLoading(false);
      if (preserveScroll && scrollY != null) {
        window.requestAnimationFrame(() => window.scrollTo(0, scrollY));
      }
    }
    return menuData;
  };

  useEffect(() => {
    loadMenus();
  }, []);

  const flatMenus = useMemo(() => flattenTree(tree), [tree]);
  const previewMenus = useMemo(
    () => (previewTree || tree || []).filter((item) => String(item.visibility || "Visible") === "Visible"),
    [previewTree, tree]
  );
  const sourceChoices = useMemo(() => {
    const query = sourceQuery.trim().toLowerCase();
    const rows =
      form.dataSource === "brands"
        ? references.brands || []
        : form.dataSource === "collection"
          ? references.collections || []
          : references.categories || [];
    return rows.filter((item) => !query || `${item.title || item.name || ""} ${item.path || ""}`.toLowerCase().includes(query));
  }, [form.dataSource, references, sourceQuery]);
  const blockedParents = new Set(descendantMenuIds(menus, form.id));
  const parentOptions = menus.filter((menu) => !blockedParents.has(Number(menu.id)));
  const referenceKey = form.type === "category" ? "categories" : `${form.type}s`;
  const referenceOptions = references[referenceKey] || [];

  const updateField = (field, value) => {
    setForm((current) => {
      const next = { ...current, [field]: value };

      if (field === "type") {
        next.referenceId = "";
        next.url = value === "page" ? "/writing-essentials" : value === "custom" ? "" : next.url;
        setLinkedItem(null);
      }

      if (field === "referenceId") {
        const selected = referenceOptions.find((item) => Number(item.id) === Number(value));
        if (selected) {
          next.url = autoUrl(form.type, selected);
        }
      }

      if (field === "url" && form.type === "page") {
        next.url = value;
      }

      return next;
    });
  };

  const readImage = async (field, file) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp|gif|svg\+xml)$/i.test(file.type)) {
      showToast("Only image files are allowed");
      return;
    }
    try {
      showToast(`Uploading ${field}...`);
      const media = await uploadAdminMedia(file, `menus/${field}`);
      updateField(field, media.url);
      showToast(`${field === "icon" ? "Icon" : "Image"} uploaded`);
    } catch (error) {
      showToast(error.message || "Unable to upload image");
    }
  };

  const menuRecord = (menu) => menus.find((row) => Number(row.id) === Number(menu.id)) || menu;

  const loadMenuBrands = async (menuId) => {
    if (!menuId) {
      setBrandMemberships([]);
      setAvailableBrands([]);
      setBrandCurated(false);
      setBrandSortMode("alphabetical");
      return;
    }
    try {
      const payload = await getAdminMenuBrands(menuId);
      setBrandMemberships(payload.memberships || []);
      setAvailableBrands(payload.availableBrands || []);
      setBrandCurated(Boolean(payload.curated));
      setBrandSortMode(payload.brandSortMode || "alphabetical");
      setBrandQuery("");
    } catch (error) {
      setBrandMemberships([]);
      setAvailableBrands([]);
      showToast(error.message || "Unable to load dropdown brands");
    }
  };

  const editMenu = (menu, records = menus, referenceMap = references) => {
    const record = records.find((row) => Number(row.id) === Number(menu.id)) || menuRecord(menu);
    const key = record.type === "category" ? "categories" : `${record.type}s`;
    const reference = (referenceMap[key] || []).find((item) => Number(item.id) === Number(record.reference_id));
    setLinkedItem(reference ? { ...reference, label: reference.title || reference.name } : null);
    setForm({
      id: record.id,
      title: record.title || "",
      type: record.type || "custom",
      referenceId: record.reference_id || "",
      url: record.url || "",
      icon: record.icon || "",
      image: record.image || "",
      parentId: record.parent_id || "",
      megaMenu: Boolean(record.mega_menu),
      sortOrder: Number(record.sort_order || 0),
      visibility: record.visibility || "Visible",
      dropdownDisplay: record.dropdown_display || "direct",
      dataSource: record.data_source || "catalog",
      sourceIds: Array.isArray(record.source_ids) ? record.source_ids.map(Number) : [],
      brandLanding: record.brand_landing || "complete",
    });
    if (isBrandDropdownPreview({ ...record, dropdown_display: record.dropdown_display })) {
      loadMenuBrands(record.id);
    } else {
      setBrandMemberships([]);
      setAvailableBrands([]);
    }
    scrollToEditor();
  };

  const saveMenu = async () => {
    if (!form.title.trim()) {
      showToast("Menu title is required");
      return;
    }

    const draftForm = { ...form };
    const draftLinked = linkedItem;
    try {
      const payload = {
        title: form.title,
        type: form.type,
        referenceId: form.referenceId || null,
        url: form.url,
        icon: form.icon,
        image: form.image,
        parentId: form.parentId || null,
        megaMenu: form.dropdownDisplay === "direct" ? false : form.dropdownDisplay === "brands" || form.dropdownDisplay === "brands_and_categories" ? true : form.megaMenu,
        sortOrder: form.sortOrder,
        visibility: form.visibility,
        dropdownDisplay: form.dropdownDisplay,
        dataSource: form.dataSource,
        sourceIds: form.sourceIds,
        brandLanding: form.brandLanding,
      };

      let savedId = form.id;
      if (form.id) {
        await updateAdminMenu(form.id, payload);
        showToast("Menu item updated");
      } else {
        const created = await createAdminMenu(payload);
        savedId = created?.menu?.id || created?.id || "";
        showToast("Menu item created");
      }

      const menuData = await loadMenus({ preserveScroll: true });
      if (savedId) {
        const saved = (menuData?.menus || []).find((row) => Number(row.id) === Number(savedId));
        if (saved) editMenu(saved, menuData.menus || [], references);
        else setForm((current) => ({ ...current, id: savedId }));
      }
    } catch (error) {
      setForm(draftForm);
      setLinkedItem(draftLinked);
      showToast(error.message || "Unable to save menu");
    }
  };

  const toggleVisibility = async (menu) => {
    const record = menuRecord(menu);
    await updateAdminMenu(record.id, {
      title: record.title,
      type: record.type,
      referenceId: record.reference_id,
      url: record.url,
      icon: record.icon,
      image: record.image,
      parentId: record.parent_id,
      megaMenu: Boolean(record.mega_menu),
      sortOrder: record.sort_order,
      visibility: record.visibility === "Visible" ? "Hidden" : "Visible",
      dropdownDisplay: record.dropdown_display,
      dataSource: record.data_source,
      sourceIds: record.source_ids,
      brandLanding: record.brand_landing,
    });
    showToast(menu.visibility === "Visible" ? "Menu item hidden" : "Menu item enabled");
    await loadMenus({ preserveScroll: true });
  };

  const removeMenu = async (menu) => {
    if (!window.confirm(`Delete ${menu.title}? Child menu items will also be soft-deleted.`)) return;
    await deleteAdminMenu(menu.id);
    showToast("Menu item deleted");
    await loadMenus({ preserveScroll: true });
  };

  const restoreMenu = async (menu) => {
    try {
      await restoreAdminMenu(menu.id);
      showToast("Menu item restored");
      await loadMenus({ preserveScroll: true });
    } catch (error) {
      showToast(error.message || "Unable to restore menu");
    }
  };

  const cloneMenu = async (menu) => {
    await duplicateAdminMenu(menu.id);
    showToast("Menu item duplicated");
    await loadMenus({ preserveScroll: true });
  };

  const persistSiblingOrder = async (siblings) => {
    await reorderAdminMenus(
      siblings.map((item, index) => ({
        id: item.id,
        parentId: item.parent_id || null,
        sortOrder: (index + 1) * 10,
      }))
    );
    await loadMenus({ preserveScroll: true });
  };

  const dropOnMenu = async (target) => {
    if (!dragId || Number(dragId) === Number(target.id)) return;
    const dragged = menus.find((menu) => Number(menu.id) === Number(dragId));
    if (!dragged) return;

    const siblings = menus
      .filter((menu) => Number(menu.parent_id || 0) === Number(target.parent_id || 0))
      .sort((left, right) => Number(left.sort_order || 0) - Number(right.sort_order || 0));
    const withoutDragged = siblings.filter((item) => Number(item.id) !== Number(dragged.id));
    const targetIndex = withoutDragged.findIndex((item) => Number(item.id) === Number(target.id));
    withoutDragged.splice(Math.max(0, targetIndex), 0, dragged);

    try {
      await persistSiblingOrder(withoutDragged);
      showToast("Menu order saved");
    } catch (error) {
      showToast(error.message || "Unable to reorder menus");
    } finally {
      setDragId(null);
    }
  };

  const moveMenu = async (menu, direction) => {
    const siblings = menus
      .filter((item) => Number(item.parent_id || 0) === Number(menu.parent_id || 0))
      .sort((left, right) => Number(left.sort_order || 0) - Number(right.sort_order || 0) || Number(left.id) - Number(right.id));
    const index = siblings.findIndex((item) => Number(item.id) === Number(menu.id));
    if (index < 0) return;
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= siblings.length) return;
    const next = [...siblings];
    const [current] = next.splice(index, 1);
    next.splice(swapIndex, 0, current);
    try {
      await persistSiblingOrder(next);
      showToast(direction === "up" ? "Moved up" : "Moved down");
    } catch (error) {
      showToast(error.message || "Unable to move menu");
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F4EF] p-4 md:p-6">
      {toast && <div className="fixed right-5 top-20 z-50 rounded-lg bg-black px-4 py-2 text-sm text-white">{toast}</div>}
      <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Menu Management</h1>
          <p className="text-sm text-gray-500">
            The storefront navbar reads this list by database sort order. Drag or use move controls — no code deploy needed.
          </p>
        </div>
        <button onClick={() => setForm(emptyForm)} className="rounded-lg bg-[#A68B5B] px-4 py-2 text-sm text-white">Add Menu Item</button>
      </div>

      <div className="flex flex-col gap-5">
        <section ref={editorRef} className="scroll-mt-24 rounded-xl border bg-white p-4 shadow-sm">
          <h2 className="font-semibold">{form.id ? "Edit Menu Item" : "Add Menu Item"}</h2>
          <div className="mt-4 space-y-3">
            <Field label="Title" value={form.title} onChange={(value) => updateField("title", value)} />
            <Select label="Type" value={form.type} onChange={(value) => updateField("type", value)} options={[["category", "Category"], ["collection", "Collection"], ["brand", "Brand"], ["page", "Static Page"], ["custom", "Custom URL"]]} />

            {["category", "collection", "brand"].includes(form.type) && (
              <label className="block">
                <span className="text-xs font-medium text-gray-500">Linked Item</span>
                <div className="mt-1">
                  <RemoteLookup
                    type={form.type === "category" ? "categories" : `${form.type}s`}
                    value={linkedItem}
                    onChange={(option) => {
                      setLinkedItem(option);
                      setForm((current) => ({
                        ...current,
                        referenceId: option?.id || "",
                        url: option ? autoUrl(current.type, option) : "",
                      }));
                    }}
                    placeholder={`Search ${form.type}...`}
                  />
                </div>
              </label>
            )}

            {form.type === "page" && (
              <Select label="Page" value={form.url} onChange={(value) => updateField("url", value)} options={references.pages.map((page) => [page.url, page.title])} />
            )}

            <Field label="URL" value={form.url} onChange={(value) => updateField("url", value)} disabled={["category", "collection", "brand"].includes(form.type)} />
            <Select label="Parent Menu" value={form.parentId} onChange={(value) => updateField("parentId", value)} options={[["", "Top level"], ...parentOptions.map((item) => [String(item.id), item.title])]} />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Sort Order" value={form.sortOrder} onChange={(value) => updateField("sortOrder", value)} />
              <Select label="Visibility" value={form.visibility} onChange={(value) => updateField("visibility", value)} options={[["Visible", "Visible"], ["Hidden", "Hidden"]]} />
            </div>
            <Select label="Dropdown Display Type" value={form.dropdownDisplay} onChange={(value) => updateField("dropdownDisplay", value)} options={DROPDOWN_OPTIONS} />
            {form.dropdownDisplay !== "direct" && (
              <Select label="Data Source" value={form.dataSource} onChange={(value) => updateField("dataSource", value)} options={SOURCE_OPTIONS} />
            )}
            {form.dropdownDisplay !== "direct" && ["categories", "brands", "collection"].includes(form.dataSource) && (
              <div className="rounded-lg border p-3">
                <Field label="Search source" value={sourceQuery} onChange={setSourceQuery} />
                <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                  {sourceChoices.map((item) => {
                    const id = Number(item.id);
                    const checked = form.sourceIds.includes(id);
                    return (
                      <label key={id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = checked
                              ? form.sourceIds.filter((value) => value !== id)
                              : form.dataSource === "collection"
                                ? [id]
                                : [...form.sourceIds, id];
                            updateField("sourceIds", next);
                          }}
                        />
                        <span>{item.path || item.title || item.name}</span>
                      </label>
                    );
                  })}
                  {!sourceChoices.length && <p className="text-xs text-gray-500">No matching source items.</p>}
                </div>
              </div>
            )}
            {(form.dropdownDisplay === "brands" || form.dropdownDisplay === "brands_and_categories") && (
              <Select
                label="Brand landing"
                value={form.brandLanding}
                onChange={(value) => updateField("brandLanding", value)}
                options={[["complete", "Complete brand catalog"], ["scoped", "Brand catalog restricted to the configured menu category scope"]]}
              />
            )}
            {form.id && (form.dropdownDisplay === "brands" || form.dropdownDisplay === "brands_and_categories" || isBrandDropdownPreview(form)) && (
              <div className="rounded-lg border p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">Dropdown brands</p>
                  <span className="text-xs text-gray-500">{brandCurated ? "Saved membership" : "Current live brands"}</span>
                </div>
                <p className="mb-2 text-xs text-gray-500">
                  Changes apply only to this dropdown. Removing a brand does not delete Brand Master, products, or the other brand dropdown.
                </p>
                <Select
                  label="Brand order"
                  value={brandSortMode}
                  onChange={setBrandSortMode}
                  options={[["alphabetical", "Alphabetical"], ["manual", "Manual order"]]}
                />
                <Field label="Search Brand Master" value={brandQuery} onChange={setBrandQuery} />
                <div className="mt-2 max-h-28 space-y-1 overflow-y-auto">
                  {filterBrandChoices(availableBrands, brandQuery, brandMemberships).slice(0, 12).map((brand) => (
                    <button
                      key={brand.id}
                      type="button"
                      onClick={() => setBrandMemberships((current) => addBrandMembership(current, brand).memberships)}
                      className="flex w-full items-center justify-between rounded border px-2 py-1 text-left text-xs"
                    >
                      <span>{brand.name}</span>
                      <span>Add</span>
                    </button>
                  ))}
                </div>
                <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
                  {sortMembershipsForDisplay(brandMemberships, brandSortMode).map((row) => (
                    <div key={row.brandId} className="rounded-lg border p-2">
                      <div className="flex items-center gap-2">
                        {(row.logoOverride || row.logo) && <img src={row.logoOverride || row.logo} alt="" className="h-6 w-6 rounded object-contain" />}
                        <p className="min-w-0 flex-1 truncate text-sm font-medium">{row.displayName || row.name || `Brand ${row.brandId}`}</p>
                        <label className="flex items-center gap-1 text-xs">
                          <input
                            type="checkbox"
                            checked={row.visible !== false}
                            onChange={(event) => setBrandMemberships((current) => updateBrandMembership(current, row.brandId, { visible: event.target.checked }))}
                          />
                          Show
                        </label>
                      </div>
                      <input
                        value={row.displayName || ""}
                        placeholder={row.name || "Display name"}
                        onChange={(event) => setBrandMemberships((current) => updateBrandMembership(current, row.brandId, { displayName: event.target.value }))}
                        className="mt-2 w-full rounded border px-2 py-1 text-xs"
                      />
                      <div className="mt-2 flex flex-wrap gap-2">
                        <label className="cursor-pointer rounded border px-2 py-1 text-xs">
                          Logo override
                          <input
                            type="file"
                            hidden
                            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                            onChange={async (event) => {
                              const file = event.target.files?.[0];
                              event.target.value = "";
                              if (!file) return;
                              try {
                                const media = await uploadAdminMedia(file, "menus/brand-logo");
                                setBrandMemberships((current) => updateBrandMembership(current, row.brandId, { logoOverride: media.url }));
                              } catch (error) {
                                showToast(error.message || "Unable to upload logo override");
                              }
                            }}
                          />
                        </label>
                        {row.logoOverride ? (
                          <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setBrandMemberships((current) => updateBrandMembership(current, row.brandId, { logoOverride: "" }))}>
                            Clear logo
                          </button>
                        ) : null}
                        {brandSortMode === "manual" && (
                          <>
                            <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setBrandMemberships((current) => moveBrandMembership(current, row.brandId, "up"))}>Move up</button>
                            <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setBrandMemberships((current) => moveBrandMembership(current, row.brandId, "down"))}>Move down</button>
                          </>
                        )}
                        <button type="button" className="rounded border border-red-200 px-2 py-1 text-xs text-red-600" onClick={() => setBrandMemberships((current) => removeBrandMembership(current, row.brandId))}>
                          Remove from this menu
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={brandSaving}
                  onClick={async () => {
                    setBrandSaving(true);
                    try {
                      const saved = await updateAdminMenuBrands(form.id, {
                        brandSortMode,
                        brandMemberships: brandMemberships.map((row, index) => ({
                          brandId: row.brandId,
                          displayName: row.displayName || "",
                          logoOverride: row.logoOverride || "",
                          sortOrder: row.sortOrder || (index + 1) * 10,
                          visible: row.visible !== false,
                        })),
                      });
                      setBrandMemberships(saved.memberships || []);
                      setBrandCurated(true);
                      await loadMenus({ preserveScroll: true });
                      showToast("Dropdown brands saved");
                    } catch (error) {
                      showToast(error.message || "Unable to save dropdown brands");
                    } finally {
                      setBrandSaving(false);
                    }
                  }}
                  className="mt-3 rounded-lg bg-[#1B332F] px-3 py-2 text-xs text-white"
                >
                  Save dropdown brands
                </button>
              </div>
            )}
            <p className="text-xs text-gray-500">
              Preview: {DROPDOWN_OPTIONS.find(([value]) => value === form.dropdownDisplay)?.[1] || "Direct Link"} · {form.sourceIds.length} selected source item(s). Landing URL stays independent.
            </p>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.megaMenu} onChange={(event) => updateField("megaMenu", event.target.checked)} />
              Enable mega-menu layout
            </label>
            <Upload label="Icon" value={form.icon} onDrop={(file) => readImage("icon", file)} onClear={() => updateField("icon", "")} />
            <Upload label="Image" value={form.image} onDrop={(file) => readImage("image", file)} onClear={() => updateField("image", "")} />
            <div className="flex gap-2">
              <button onClick={saveMenu} className="rounded-lg bg-[#A68B5B] px-4 py-2 text-sm text-white">Save</button>
              {form.id && <button onClick={() => setForm(emptyForm)} className="rounded-lg border px-4 py-2 text-sm">Cancel</button>}
            </div>
          </div>
        </section>

        <section className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <h2 className="font-semibold">Navbar Menu Tree</h2>
            <p className="text-xs text-gray-500">
              Drag within the same level, or use Move up / Move down. Order is saved immediately. Category-linked
              items sync from Manage Categories (titles/visibility you customized are kept). Custom links stay separate.
            </p>
          </div>
          {loading ? (
            <div className="p-8 text-center text-sm text-gray-500">Loading menus...</div>
          ) : flatMenus.length ? (
            <div className="space-y-2">
              {flatMenus.map(({ item, depth }) => (
                <div
                  key={item.id}
                  draggable
                  onDragStart={() => setDragId(item.id)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => dropOnMenu(item)}
                  className="flex flex-col gap-3 rounded-xl border bg-white p-3 text-sm shadow-sm md:flex-row md:items-center"
                  style={{ marginLeft: `${depth * 22}px` }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="cursor-grab text-gray-400">::</span>
                    {item.icon && <img src={item.icon} alt="" className="h-8 w-8 rounded object-contain" />}
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{item.title}</p>
                      <p className="truncate text-xs text-gray-500">
                        #{item.id} · sort {item.sort_order} · {item.type} · {item.url || "No URL"}
                        {Array.isArray(item.children) && item.children.length
                          ? ` · ${item.children.length} child link(s)`
                          : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isCategoryLinkedMenu(item) ? (
                      <span className="rounded-full bg-[#E8F1FF] px-2 py-1 text-xs text-[#1B4F72]">Category-linked</span>
                    ) : (
                      <span className="rounded-full bg-[#F3F0EA] px-2 py-1 text-xs text-[#5C5346]">
                        {item.type === "custom" ? "Custom link" : item.type || "Menu"}
                      </span>
                    )}
                    {isBrandDropdownPreview(item) && <span className="rounded-full bg-[#FFF4DC] px-2 py-1 text-xs text-[#7A4D18]">Brand dropdown</span>}
                    {item.mega_menu && !isBrandDropdownPreview(item) && <span className="rounded-full bg-gray-100 px-2 py-1 text-xs text-gray-600">Mega</span>}
                    <span className={`rounded-full px-2 py-1 text-xs ${item.visibility === "Visible" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{item.visibility}</span>
                    <button onClick={() => moveMenu(item, "up")} className="rounded border px-3 py-1 text-xs">Move up</button>
                    <button onClick={() => moveMenu(item, "down")} className="rounded border px-3 py-1 text-xs">Move down</button>
                    <button onClick={() => toggleVisibility(item)} className="rounded border px-3 py-1 text-xs">{item.visibility === "Visible" ? "Hide" : "Show"}</button>
                    <button onClick={() => editMenu(item)} className="rounded border px-3 py-1 text-xs">Edit</button>
                    <button onClick={() => cloneMenu(item)} className="rounded border px-3 py-1 text-xs">Duplicate</button>
                    <button onClick={() => removeMenu(item)} className="rounded border border-red-200 px-3 py-1 text-xs text-red-600">Delete</button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-sm text-gray-500">No menus created yet.</div>
          )}

          <div className="mt-6 rounded-xl border bg-[#93c57287] p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Desktop Preview (Visible items only)</p>
            <div className="flex flex-wrap gap-2 rounded-lg bg-[#bf7b28] p-3">
              {previewMenus.map((item) => {
                const childTitles = (item.children || []).map((child) => child.title).filter(Boolean);
                const showCaret = isBrandDropdownPreview(item) || childTitles.length > 0;
                return (
                  <div key={item.id} className="group relative">
                    <span className="inline-flex rounded-full px-4 py-2 text-sm font-semibold text-white">
                      {item.title}
                      {showCaret ? " ▾" : ""}
                    </span>
                    {isBrandDropdownPreview(item) && (
                      <div className="mt-2 hidden min-w-44 rounded-lg bg-white p-3 text-sm shadow group-hover:block">
                        <p className="text-xs text-gray-500">
                          {(item.children || []).filter((child) => child.type === "brand").length} brands in this dropdown.
                        </p>
                      </div>
                    )}
                    {!isBrandDropdownPreview(item) && childTitles.length > 0 && (
                      <div className="mt-2 hidden min-w-48 rounded-lg bg-white p-3 text-sm shadow group-hover:block">
                        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                          Subcategories
                        </p>
                        <ul className="space-y-1 text-xs text-[#242414]">
                          {childTitles.slice(0, 8).map((title) => (
                            <li key={title}>{title}</li>
                          ))}
                          {childTitles.length > 8 ? (
                            <li className="text-gray-400">+{childTitles.length - 8} more</li>
                          ) : null}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })}
              {!previewMenus.length && <span className="text-sm text-white/90">No visible menus</span>}
            </div>
          </div>
        </section>

        {!!deletedMenus.length && (
          <section className="rounded-xl border bg-white p-4 shadow-sm">
            <h2 className="font-semibold">Soft-deleted menus</h2>
            <p className="mt-1 text-xs text-gray-500">Restore returns the item to Visible. Restore parents before children.</p>
            <div className="mt-3 space-y-2">
              {deletedMenus.map((item) => (
                <div key={item.id} className="flex flex-col gap-2 rounded-lg border border-dashed p-3 text-sm md:flex-row md:items-center md:justify-between">
                  <div>
                    <p className="font-semibold">{item.title}</p>
                    <p className="text-xs text-gray-500">#{item.id} · {item.type} · {item.url || "No URL"}</p>
                  </div>
                  <button onClick={() => restoreMenu(item)} className="rounded border border-green-200 px-3 py-1 text-xs text-green-700">Restore</button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function flattenTree(items = [], depth = 0) {
  return items.flatMap((item) => [
    { item, depth },
    ...flattenTree(item.children || [], depth + 1),
  ]);
}

function autoUrl(type, item) {
  if (type === "category") return `/writing-essentials?category=${item.id}`;
  if (type === "collection") return `/collections/${item.slug}`;
  if (type === "brand") return `/brand/${item.slug}`;
  return "";
}

function Field({ label, value, onChange, disabled = false }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-gray-500">{label}</span>
      <input disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm disabled:bg-gray-100" />
    </label>
  );
}

function Select({ label, value, onChange, options }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-gray-500">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className="mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm">
        {options.map(([optionValue, labelText]) => <option key={optionValue} value={optionValue}>{labelText}</option>)}
      </select>
    </label>
  );
}

function Upload({ label, value, onDrop, onClear }) {
  return (
    <div className="rounded-lg border border-dashed p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-gray-500">{label}</span>
        {value && <button onClick={onClear} className="text-xs text-red-600">Clear</button>}
      </div>
      {value && <img src={value} alt="" className="mb-2 h-16 w-full rounded object-contain" />}
      <label className="inline-flex cursor-pointer rounded border bg-white px-3 py-1.5 text-xs">
        Choose {label}
        <input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" onChange={(event) => onDrop(event.target.files?.[0])} />
      </label>
    </div>
  );
}

export default MenuManagement;
