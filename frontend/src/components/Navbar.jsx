import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import logo from "../assets/golden-creation-official-logo.png";
import searchIcon from "../assets/search.png";
import heartIcon from "../assets/heart.png";
import cartIcon from "../assets/shopping-cart.png";
import menuIcon from "../assets/menu.png";
import caretDown from "../assets/caret-down.png";

import { useAppStore } from "../context/AppContext";
import {
  buildImageUrl,
  formatCurrency,
  getBrands,
  getCategories,
  getCollections,
  getNavbarMenu,
  getProducts,
  productPath,
  pushDataLayer,
} from "../lib/api";
import { brandMenuChildren } from "../lib/brandCatalog";
import {
  isBrandDropdownMenu,
  removeLegacyBrandPenMenuItems,
  resolveStorefrontMenuUrl,
} from "../lib/menuBrandDropdown";
import { categoryScopeListingUrl } from "../lib/catalogListingContext";
import BrandShopMegaMenu, { BrandMobileItem } from "./BrandShopMegaMenu";

/**
 * Storefront dropdowns are brand-only. Category menus navigate to listings.
 */
function menuSupportsDropdown(item) {
  const display = String(item?.dropdown_display || "").trim().toLowerCase();
  if (display === "direct") return false;
  if (isBrandDropdownMenu(item)) return true;
  if (display === "custom_links") return Array.isArray(item?.children) && item.children.length > 0;
  return false;
}

function usesMegaMenuLayout(item) {
  return isBrandDropdownMenu(item);
}

function isCategoryListingMenu(item) {
  if (!item || isBrandDropdownMenu(item)) return false;
  const display = String(item.dropdown_display || "").trim().toLowerCase();
  if (display === "categories") return true;
  if (item.linked_category || String(item.type || "").toLowerCase() === "category") return true;
  const url = String(item.url || "");
  return url.includes("category=") || url.includes("categories=") || url.startsWith("/category/") || url.includes("?q=");
}

function canonicalizeCategoryMenus(items, categories) {
  return (items || []).map((item) => {
    const sourceIds = Array.isArray(item.source_ids) && item.source_ids.length
      ? item.source_ids
      : item.reference_id
        ? [item.reference_id]
        : [];
    const scopedUrl = isCategoryListingMenu(item) ? categoryScopeListingUrl(categories, sourceIds) : "";
    return {
      ...item,
      url: scopedUrl || item.url,
      children: Array.isArray(item.children) ? canonicalizeCategoryMenus(item.children, categories) : [],
    };
  });
}

function hasHydratedBrandChildren(item) {
  return Array.isArray(item?.children) && item.children.some((child) => child?.type === "brand" || child?.id === "no-brands");
}

function isBrandedPenMenuItem(item) {
  const url = String(item?.url || "").replace(/\/+$/, "").toLowerCase();
  const title = String(item?.title || "").trim().toLowerCase();
  return url === "/branded-pens" || url.endsWith("/branded-pens") || /^branded pens?$/.test(title);
}

function hydrateBrandMenus(items, brands) {
  return items.map((item) => ({
    ...item,
    children: isBrandDropdownMenu(item)
      ? hasHydratedBrandChildren(item)
        ? item.children
        : String(item.data_source || "") === "catalog" || !item.data_source
          ? brandMenuChildren(brands, { brandedPens: isBrandedPenMenuItem(item) })
          : item.children || []
      : Array.isArray(item.children)
      ? hydrateBrandMenus(item.children, brands)
      : [],
  }));
}

function hydrateCategoryCounts(items, counts) {
  return items.map((item) => {
    const categoryId = Number(item.reference_id || item.category_id || 0);
    const count = categoryId ? counts.get(categoryId) : undefined;
    return {
      ...item,
      product_count: count ?? item.product_count,
      children: Array.isArray(item.children) ? hydrateCategoryCounts(item.children, counts) : [],
    };
  });
}

const Navbar = () => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [menuItems, setMenuItems] = useState([]);
  const [menuState, setMenuState] = useState("loading");
  const [activeMenuId, setActiveMenuId] = useState(null);
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] =
    useState(false);
  const [showSearchResults, setShowSearchResults] =
    useState(false);
  const [activeHeaderPopup, setActiveHeaderPopup] = useState(null);
  const navRef = useRef(null);
  const closePopupTimerRef = useRef(null);
  const searchRequestSeq = useRef(0);

  const {
    cartCount,
    cartItems,
    currentUser,
    logout,
    wishlistItems,
  } = useAppStore();

  const navigate = useNavigate();

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (!event.target?.closest?.("[data-header-popup]")) {
        window.clearTimeout(closePopupTimerRef.current);
        setActiveHeaderPopup(null);
      }
      if (navRef.current?.contains(event.target)) return;
      setActiveMenuId(null);
      setActiveHeaderPopup(null);
      setShowSearchResults(false);
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("touchstart", closeOnOutsideClick, { passive: true });

    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("touchstart", closeOnOutsideClick);
      window.clearTimeout(closePopupTimerRef.current);
    };
  }, []);

  const openHeaderPopup = (popupId) => {
    window.clearTimeout(closePopupTimerRef.current);
    setActiveHeaderPopup(popupId);
  };

  const closeHeaderPopup = () => {
    window.clearTimeout(closePopupTimerRef.current);
    closePopupTimerRef.current = window.setTimeout(() => {
      setActiveHeaderPopup(null);
    }, 220);
  };

  const dismissHeaderPopup = () => {
    window.clearTimeout(closePopupTimerRef.current);
    setActiveHeaderPopup(null);
  };

  useEffect(() => {
    let ignore = false;

    getNavbarMenu()
      .then(async (items) => {
        if (ignore) return;
        const sourceItems = removeLegacyBrandPenMenuItems(items);
        const hydrated = sourceItems.every((item) => !isBrandDropdownMenu(item) || hasHydratedBrandChildren(item));
        const [brandResult, categories] = await Promise.all([
          hydrated
            ? Promise.resolve({ ok: true, brands: [] })
            : getBrands({ sort: "name" })
                .then((brands) => ({ ok: true, brands }))
                .catch(() => ({ ok: false, brands: [] })),
          getCategories().catch(() => []),
        ]);
        if (ignore) return;
        const categoryCounts = new Map(
          (categories || []).map((category) => [Number(category.id), Number(category.product_count || category.productCount || 0)])
        );
        const brandChildren = brandResult.ok
          ? null
          : [{ id: "brand-error", title: "Brands could not be loaded", url: "/brands", children: [] }];
        setMenuItems(
          canonicalizeCategoryMenus(
            hydrateCategoryCounts(
              hydrated
                ? sourceItems
                : brandResult.ok
                ? hydrateBrandMenus(sourceItems, brandResult.brands)
                : sourceItems.map((item) => ({
                    ...item,
                    children: isBrandDropdownMenu(item) && !hasHydratedBrandChildren(item) ? brandChildren : item.children || [],
                  })),
              categoryCounts
            ),
            categories
          )
        );
        // Intentionally empty DB menus stay empty — never inject a hardcoded static order.
        setMenuState(sourceItems.length ? "ready" : "empty");
      })
      .catch(() => {
        if (!ignore) {
          setMenuItems([]);
          setMenuState("error");
        }
      });

    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    const term = search.trim().toLowerCase();

    if (term.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return undefined;
    }

    let ignore = false;
    const requestId = ++searchRequestSeq.current;

    setSearchLoading(true);

    const timeoutId = window.setTimeout(() => {
      Promise.all([
        getProducts({ q: term, limit: 6 }),
        getBrands({ sort: "name" }),
        getCollections({ limit: 100 }),
      ])
        .then(([items, brands, collections]) => {
          if (ignore || requestId !== searchRequestSeq.current) return;

          const brandMatches = brands
            .filter((brand) => `${brand.name} ${brand.description || ""}`.toLowerCase().includes(term))
            .slice(0, 3)
            .map((brand) => ({ ...brand, type: "brand" }));

          const productMatches = (Array.isArray(items) ? items : [])
            .slice(0, 6)
            .map((product) => ({ ...product, type: "product" }));

          const collectionMatches = collections
            .filter((collection) => `${collection.name} ${collection.description || ""}`.toLowerCase().includes(term))
            .slice(0, 3)
            .map((collection) => ({ ...collection, type: "collection" }));

          setSearchResults([...brandMatches, ...collectionMatches, ...productMatches].slice(0, 7));
        })
        .catch(() => {
          if (!ignore && requestId === searchRequestSeq.current) {
            setSearchResults([]);
          }
        })
        .finally(() => {
          if (!ignore && requestId === searchRequestSeq.current) {
            setSearchLoading(false);
          }
        });
    }, 250);

    return () => {
      ignore = true;
      window.clearTimeout(timeoutId);
    };
  }, [search]);

  const handleSearch = () => {
    const term = search.trim();

    if (!term) {
      navigate("/writing-essentials");
      return;
    }

    navigate(
      `/writing-essentials?q=${encodeURIComponent(
        term
      )}`
    );

    pushDataLayer("search", { search_term: term });

    setOpen(false);
    setShowSearchResults(false);
  };

  const handleSearchSelect = (item) => {
    navigate(
      item.type === "brand"
        ? `/brand/${item.slug}`
        : item.type === "collection"
        ? `/collections/${item.slug}`
        : productPath(item)
    );

    setSearch("");
    setOpen(false);
    setShowSearchResults(false);
  };

  const userLabel =
    currentUser?.name
      ?.trim()
      ?.charAt(0)
      ?.toUpperCase() ||
    currentUser?.email
      ?.trim()
      ?.charAt(0)
      ?.toUpperCase();
  const profileImageUrl = currentUser?.profileImage || currentUser?.profile_image || currentUser?.image;

  const navItemClass =
    "rounded-full px-2 py-1.5 text-center text-[11px] font-semibold leading-tight tracking-wide text-white transition-all duration-200 hover:bg-[#93C57287] hover:text-[#1B332F] border border-transparent hover:border-white/40 xl:px-2.5 xl:text-xs";

  const handleMenuNavigate = (item) => {
    const destination = resolveStorefrontMenuUrl(item?.url);
    if (!destination) return;

    if (/^https?:\/\//i.test(destination)) {
      window.open(destination, "_blank", "noopener,noreferrer");
    } else {
      navigate(destination);
    }

    setOpen(false);
    setActiveMenuId(null);
  };

  return (
    <nav ref={navRef} className="sticky top-0 z-[1000] border-b border-[#E8DDBF] bg-white/95 shadow-sm backdrop-blur">
      {/* Keep the header row above the category bar so its dropdowns are not covered. */}
      <div data-header-row className="relative z-[3100] px-3 py-3 md:px-8">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <img
            src={logo}
            alt="Golden Creation"
            onClick={() => navigate("/")}
            className="h-9 max-w-[210px] cursor-pointer object-contain md:h-14 md:max-w-[34%] lg:max-w-none"
          />

          <div className="relative hidden min-w-0 max-w-xl flex-1 md:block lg:min-w-[320px]">
            <SearchBox
              value={search}
              placeholder="Search pens, notebooks, art supplies..."
              onChange={(value) => {
                setSearch(value);
                setShowSearchResults(true);
              }}
              onSubmit={handleSearch}
              onFocus={() =>
                setShowSearchResults(true)
              }
              onBlur={() =>
                window.setTimeout(
                  () => setShowSearchResults(false),
                  120
                )
              }
            />

            <SearchResults
              visible={showSearchResults}
              query={search}
              loading={searchLoading}
              results={searchResults}
              onSelect={handleSearchSelect}
              onViewAll={handleSearch}
            />
          </div>

          <div className="flex shrink-0 items-center gap-2 md:gap-4">
            <HeaderHoverAction
              id="wishlist"
              icon={heartIcon}
              count={wishlistItems.length}
              onClick={() => navigate("/wishlist")}
              label="Wishlist"
              countClass="bg-[#404C31]"
              activePopup={activeHeaderPopup}
              onOpen={openHeaderPopup}
              onClose={closeHeaderPopup}
              onDismiss={dismissHeaderPopup}
            >
              <PopupTitle title="Wishlist" meta={`${wishlistItems.length} product${wishlistItems.length === 1 ? "" : "s"}`} />
              <MiniItemList items={wishlistItems} emptyText="Your wishlist is empty." />
              <PopupButton onClick={() => navigate("/wishlist")}>View Wishlist</PopupButton>
            </HeaderHoverAction>

            <HeaderHoverAction
              id="cart"
              icon={cartIcon}
              count={cartCount}
              onClick={() => navigate("/cart")}
              label="Cart"
              countClass="bg-[#1B332F]"
              activePopup={activeHeaderPopup}
              onOpen={openHeaderPopup}
              onClose={closeHeaderPopup}
              onDismiss={dismissHeaderPopup}
            >
              <PopupTitle title="Cart" meta={`${cartCount} item${cartCount === 1 ? "" : "s"}`} />
              <MiniItemList items={cartItems} emptyText="Your cart is empty." showQuantity />
              {!!cartItems.length && (
                <p className="mt-2 border-t pt-2 text-right text-sm font-semibold text-[#1B332F]">
                  {formatCurrency(cartItems.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1), 0))}
                </p>
              )}
              <PopupButton onClick={() => navigate("/cart")}>View Cart</PopupButton>
            </HeaderHoverAction>

            {currentUser ? (
              <div
                data-header-popup="account"
                className="relative hidden md:block"
                onMouseEnter={() => openHeaderPopup("account")}
                onMouseLeave={closeHeaderPopup}
                onFocus={() => openHeaderPopup("account")}
                onBlur={closeHeaderPopup}
                onKeyDown={(event) => handleHeaderPopupKeyDown(event, "account", openHeaderPopup, dismissHeaderPopup)}
              >
                <button
                  type="button"
                  onClick={() => navigate("/profile")}
                  className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-[#1B332F] text-xs font-semibold text-white shadow-sm transition hover:bg-[#142621]"
                  aria-label="Account"
                  aria-expanded={activeHeaderPopup === "account"}
                  aria-controls="header-account-menu"
                >
                  {profileImageUrl ? (
                    <img
                      src={buildImageUrl(profileImageUrl)}
                      alt={currentUser?.name || "Profile"}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    userLabel || "U"
                  )}
                </button>
                <div
                  id="header-account-menu"
                  className={`absolute right-0 top-full z-[1010] w-52 pt-2 text-sm transition ${
                    activeHeaderPopup === "account"
                      ? "visible opacity-100"
                      : "invisible opacity-0"
                  }`}
                >
                  <div className="rounded-xl border border-gray-100 bg-white p-3 shadow-xl">
                  <button type="button" onClick={() => navigate("/profile")} className="w-full rounded-lg px-3 py-2 text-left font-medium hover:bg-[#93c57287] focus-visible:bg-[#93c57287]">
                    Profile Dashboard
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      logout();
                      navigate("/");
                    }}
                    className="mt-1 w-full rounded-lg px-3 py-2 text-left font-medium text-red-600 hover:bg-red-50 focus-visible:bg-red-50"
                  >
                    Logout
                  </button>
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => navigate("/login")}
                className="hidden rounded-full border border-[#1B332F] px-4 py-2 text-sm font-semibold text-[#1B332F] transition hover:bg-[#93C57287] md:flex"
              >
                Sign In
              </button>
            )}

            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg lg:hidden"
              aria-label={open ? "Close menu" : "Open menu"}
              aria-expanded={open}
              aria-controls="mobile-store-menu"
              onClick={() => setOpen(!open)}
            >
              <img src={menuIcon} alt="" className="h-7 w-7" />
            </button>
          </div>
        </div>

        <div className="mx-auto mt-3 max-w-7xl md:hidden">
          <div className="relative">
            <SearchBox
              value={search}
              placeholder="Search products..."
              onChange={(value) => {
                setSearch(value);
                setShowSearchResults(true);
              }}
              onSubmit={handleSearch}
              onFocus={() =>
                setShowSearchResults(true)
              }
              onBlur={() =>
                window.setTimeout(
                  () => setShowSearchResults(false),
                  120
                )
              }
            />

            <SearchResults
              visible={showSearchResults}
              query={search}
              loading={searchLoading}
             results={searchResults}
              onSelect={handleSearchSelect}
              onViewAll={handleSearch}
            />
          </div>
        </div>

        {open && (
          <div id="mobile-store-menu" className="mx-auto mt-3 flex max-h-[calc(100dvh-12rem)] max-w-7xl flex-col gap-2 overflow-y-auto overscroll-contain [&>*]:shrink-0 rounded-2xl border border-gray-100 bg-[#93c57287] p-3 lg:hidden">
            {menuState === "loading" && <p className="px-3 py-2 text-sm">Loading menu…</p>}
            {menuState === "empty" && <p className="px-3 py-2 text-sm">No menu items are published.</p>}
            {menuState === "error" && <p className="px-3 py-2 text-sm">Menu could not be loaded.</p>}
            {menuItems.map((item) => (
              <MobileMenuItem
                key={item.id}
                item={item}
                onNavigate={handleMenuNavigate}
              />
            ))}
            {[
              [
                currentUser ? "Profile" : "Sign In",
                currentUser ? "/profile" : "/login",
              ],
              ["Orders", "/orders"],
            ].map(([label, path]) => (
              <button
                key={label}
                type="button"
                onClick={() => {
                  navigate(path);
                  setOpen(false);
                }}
                className="rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#93C57287] hover:text-[#1B332F]"
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* SECONDARY MENU */}

      <div className="relative z-[3000] hidden border-t border-[#1B332F] bg-[#1B332F] px-2 shadow-sm lg:block lg:px-4">
        <DesktopMenuBar
          menuItems={menuItems}
          menuState={menuState}
          activeMenuId={activeMenuId}
          navItemClass={navItemClass}
          onActivate={setActiveMenuId}
          onNavigate={handleMenuNavigate}
        />
      </div>
    </nav>
  );
};

function DesktopMenuBar({
  menuItems,
  menuState,
  activeMenuId,
  navItemClass,
  onActivate,
  onNavigate,
}) {
  const barRef = useRef(null);
  const [visibleCount, setVisibleCount] = useState(menuItems.length);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    const node = barRef.current;
    if (!node) return undefined;

    const measure = () => {
      const width = node.clientWidth || 0;
      if (!width || !menuItems.length) {
        setVisibleCount(menuItems.length);
        return;
      }
      const reserved = 88;
      let used = 0;
      let count = 0;
      const buttons = [...node.querySelectorAll("[data-menu-measure='1']")];
      for (const button of buttons) {
        const next = used + button.offsetWidth + 4;
        if (count > 0 && next > width - reserved) break;
        used = next;
        count += 1;
      }
      setVisibleCount(count || menuItems.length);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [menuItems]);

  const visibleItems = menuItems.slice(0, visibleCount);
  const overflowItems = menuItems.slice(visibleCount);

  return (
    <div ref={barRef} className="relative flex w-full items-center gap-1 overflow-visible px-1 py-2">
      <div className="pointer-events-none absolute left-0 top-0 -z-10 flex opacity-0" aria-hidden="true">
        {menuItems.map((item) => (
          <span key={`measure-${item.id}`} data-menu-measure="1" className={`${navItemClass} whitespace-nowrap px-3`}>
            {item.title}
          </span>
        ))}
      </div>
      {menuState === "loading" && (
        <p className="px-3 py-2 text-sm text-white/90">Loading menu…</p>
      )}
      {menuState === "empty" && (
        <p className="px-3 py-2 text-sm text-white/90">No menu items are published.</p>
      )}
      {menuState === "error" && (
        <p className="px-3 py-2 text-sm text-white/90">Menu could not be loaded.</p>
      )}
      {visibleItems.map((item) => (
        <DesktopMenuItem
          key={item.id}
          item={item}
          activeMenuId={activeMenuId}
          navItemClass={navItemClass}
          onActivate={onActivate}
          onNavigate={onNavigate}
        />
      ))}
      {overflowItems.length > 0 && (
        <div className="relative shrink-0">
          <button
            type="button"
            className={`${navItemClass} whitespace-nowrap`}
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((current) => !current)}
          >
            More
          </button>
          {moreOpen && (
            <div className="absolute right-0 top-full z-[3001] mt-1 min-w-56 rounded-xl bg-white p-2 text-[#242414] shadow-2xl ring-1 ring-black/5">
              {overflowItems.map((item) => (
                <DesktopMenuItem
                  key={item.id}
                  item={item}
                  activeMenuId={activeMenuId}
                  navItemClass="rounded-lg px-3 py-2 text-left text-sm font-medium text-[#242414] hover:bg-[#93c57287]"
                  onActivate={onActivate}
                  onNavigate={(next) => {
                    onNavigate(next);
                    setMoreOpen(false);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DesktopMenuItem({
  item,
  activeMenuId,
  navItemClass,
  onActivate,
  onNavigate,
}) {
  const supportsDropdown = menuSupportsDropdown(item);
  const hasChildren = supportsDropdown && Array.isArray(item.children) && item.children.length > 0;
  const isOpen = activeMenuId === item.id;
  const megaLayout = usesMegaMenuLayout(item);
  const scrollableMenu = megaLayout || item.children?.length > 12;
  const menuPanelRef = useRef(null);
  const closeMenuTimerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    menuPanelRef.current?.querySelector("[role='menuitem']")?.focus();
  }, [isOpen]);

  useEffect(() => () => window.clearTimeout(closeMenuTimerRef.current), []);

  const openMenu = () => {
    if (!hasChildren) return;
    window.clearTimeout(closeMenuTimerRef.current);
    onActivate(item.id);
  };

  const scheduleCloseMenu = () => {
    if (!hasChildren) return;
    window.clearTimeout(closeMenuTimerRef.current);
    closeMenuTimerRef.current = window.setTimeout(() => onActivate(null), 180);
  };

  return (
    <div
      className="relative shrink-0"
      onMouseEnter={openMenu}
      onMouseLeave={scheduleCloseMenu}
      onKeyDown={(event) => {
        if (event.key === "Escape") onActivate(null);
        if (event.key === "ArrowDown" && hasChildren) {
          event.preventDefault();
          onActivate(item.id);
          menuPanelRef.current?.querySelector("[role='menuitem']")?.focus();
        }
      }}
    >
      <button
        type="button"
        onClick={() => (hasChildren ? onActivate(isOpen ? null : item.id) : onNavigate(item))}
        className={`${navItemClass} flex items-center justify-center gap-1 whitespace-nowrap`}
        title={item.title}
        aria-expanded={hasChildren ? isOpen : undefined}
      >
        {item.icon && <img src={item.icon} alt="" className="h-4 w-4 object-contain" />}
        <span>{item.title}</span>
        {hasChildren && <img src={caretDown} className="h-3 w-3 object-contain brightness-0 invert" />}
      </button>

      {hasChildren && isOpen && isBrandDropdownMenu(item) && (
        <div ref={menuPanelRef}>
          <BrandShopMegaMenu item={item} onNavigate={onNavigate} />
        </div>
      )}

      {hasChildren && isOpen && !isBrandDropdownMenu(item) && (
        <div ref={menuPanelRef} className={`z-[3001] rounded-xl bg-white p-4 text-[#242414] shadow-2xl ring-1 ring-black/5 ${scrollableMenu ? "absolute left-0 top-full max-h-[72vh] min-w-64 overflow-y-auto overscroll-contain" : "absolute left-0 top-full w-64"}`}>
          <div className="space-y-1" role="menu">
            {item.children.map((child) => (
              <MenuBranch key={child.id} item={child} onNavigate={onNavigate} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function MenuBranch({ item, onNavigate }) {
  const nested = Array.isArray(item.children) && item.children.length > 0;
  return (
    <div className="min-w-0" role="none">
      <button
        type="button"
        role="menuitem"
        onClick={() => onNavigate(item)}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#93c57287] focus:bg-[#93c57287]"
      >
        {item.icon && <img src={item.icon} alt="" className="h-5 w-5 rounded object-contain" />}
        <span className="min-w-0 truncate">{item.title}</span>
        {Number(item.product_count) > 0 ? (
          <span className="ml-auto shrink-0 text-xs text-[#1B332F]/70">{item.product_count}</span>
        ) : null}
      </button>
      {nested && (
        <div className="ml-3 border-l border-[#E7DDC8] pl-2">
          {item.children.map((child) => (
            <MenuBranch key={child.id} item={child} onNavigate={onNavigate} />
          ))}
        </div>
      )}
    </div>
  );
}

function MobileMenuItem({ item, onNavigate, depth = 0 }) {
  const [expanded, setExpanded] = useState(false);
  const supportsDropdown = menuSupportsDropdown(item);
  const hasChildren = supportsDropdown && Array.isArray(item.children) && item.children.length > 0;

  if (item?.type === "brand") {
    return <BrandMobileItem item={item} onNavigate={onNavigate} depth={depth} />;
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => (hasChildren ? setExpanded((current) => !current) : onNavigate(item))}
        className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#93C57287] hover:text-[#1B332F]"
        style={{ paddingLeft: `${12 + depth * 16}px` }}
      >
        <span>{item.title}</span>
        {hasChildren && <span>{expanded ? "-" : "+"}</span>}
      </button>
      {expanded && hasChildren && (
        <div className={`mt-1 space-y-1 ${isBrandDropdownMenu(item) || item.children.length > 12 ? "max-h-[50vh] overflow-y-auto overscroll-contain" : ""}`}>
          {item.children.map((child) => (
            <MobileMenuItem key={child.id} item={child} onNavigate={onNavigate} depth={depth + 1} />
          ))}
          {item.url && (
            <button
              type="button"
              onClick={() => onNavigate(item)}
              className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#1B332F] hover:bg-[#93C57287]"
              style={{ paddingLeft: `${28 + depth * 16}px` }}
            >
              View all {item.title}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SearchBox({
  value,
  placeholder,
  onChange,
  onSubmit,
  onFocus,
  onBlur,
}) {
  return (
    <div className="flex items-center gap-2 rounded-full border border-gray-200 bg-[#F7F5EF] px-4 py-2.5 focus-within:border-[#1B332F] focus-within:bg-white">
      <button
        type="button"
        onClick={onSubmit}
        aria-label="Search products"
      >
        <img
          src={searchIcon}
          className="w-4 opacity-60"
        />
      </button>

      <input
        type="text"
        placeholder={placeholder}
        value={value}
        onChange={(event) =>
          onChange(event.target.value)
        }
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            onSubmit();
          }
        }}
        className="w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-gray-400"
      />
    </div>
  );
}

function SearchResults({
  visible,
  query,
  loading,
  results,
  onSelect,
  onViewAll,
}) {
  const term = query.trim();

  if (!visible || term.length < 2) {
    return null;
  }

  return (
    <div className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-xl">
      <div className="max-h-[360px] overflow-y-auto p-2">
        {loading && (
          <p className="px-3 py-3 text-sm text-gray-500">
            Searching catalog...
          </p>
        )}

        {!loading &&
          results.length === 0 && (
            <div className="px-3 py-4">
              <p className="text-sm font-semibold text-[#242414]">
                No results found
              </p>

              <p className="mt-1 text-xs text-gray-500">
                Try another keyword or browse all products.
              </p>
            </div>
          )}

        {!loading &&
          results.map((product) => (
            <button
              key={product.id}
              type="button"
              onMouseDown={(event) =>
                event.preventDefault()
              }
              onClick={() => onSelect(product)}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-[#93c57287]"
            >
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#F7F5EF]">
                {product.type === "brand" && product.logo ? (
                  <img
                    src={product.logo}
                    alt={product.name}
                    className="h-full w-full rounded-lg object-contain p-1"
                  />
                ) : product.type === "collection" && product.banner ? (
                  <img
                    src={product.banner}
                    alt={product.name}
                    className="h-full w-full rounded-lg object-cover"
                  />
                ) : product.imageUrl ? (
                  <img
                    src={product.imageUrl}
                    alt={product.name}
                    className="h-full w-full rounded-lg object-contain p-1"
                  />
                ) : (
                  <img
                    src={searchIcon}
                    alt=""
                    className="h-5 w-5 opacity-40"
                  />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[#242414]">
                  {product.name}
                </p>

                <p className="truncate text-xs text-gray-500">
                  {product.type === "brand"
                    ? `${product.product_count || 0} products`
                    : product.type === "collection"
                    ? `${product.product_count || 0} products - Collection`
                    : `${product.brand} - ${product.categoryName}`}
                </p>
              </div>

              {product.type === "brand" ? (
                <span className="shrink-0 rounded-full bg-[#93C57287] px-2 py-1 text-xs font-semibold text-[#1B332F]">
                  Brand
                </span>
              ) : product.type === "collection" ? (
                <span className="shrink-0 rounded-full bg-[#EEF6FF] px-2 py-1 text-xs font-semibold text-[#1F5D8A]">
                  Collection
                </span>
              ) : (
                <span className="shrink-0 text-xs font-semibold text-[color:var(--gc-price,#1B332F)]">
                  {formatCurrency(product.price)}
                </span>
              )}
            </button>
          ))}
      </div>

      <button
        type="button"
        onMouseDown={(event) =>
          event.preventDefault()
        }
        onClick={onViewAll}
        className="flex w-full items-center justify-between border-t border-gray-100 px-4 py-3 text-sm font-semibold text-[#1B332F] transition hover:bg-[#93C57287]"
      >
        View all results for "{term}"

        <span aria-hidden="true">-&gt;</span>
      </button>
    </div>
  );
}

function IconButton({
  icon,
  count,
  onClick,
  label,
  countClass,
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white transition hover:border-[#1B332F] hover:bg-[#93C57287]"
      aria-label={label}
    >
      <img src={icon} className="h-5 w-5" />

      {count > 0 && (
        <span
          className={`absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] text-white ${countClass}`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

function handleHeaderPopupKeyDown(event, id, onOpen, onDismiss) {
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  const [trigger, ...items] = buttons;
  if (!trigger || !items.length) return;
  const panel = event.currentTarget.lastElementChild;
  if (!panel || window.getComputedStyle(panel).display === "none") return;

  if (event.key === "Escape") {
    trigger.focus();
    // Focusing the trigger reopens the popup, so dismiss after focus moves.
    window.setTimeout(onDismiss, 0);
    return;
  }

  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  onOpen(id);
  const index = items.indexOf(document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = index === -1
    ? (step === 1 ? 0 : items.length - 1)
    : (index + step + items.length) % items.length;
  window.setTimeout(() => items[next].focus(), 0);
}

function HeaderHoverAction({
  id,
  icon,
  count,
  onClick,
  label,
  countClass,
  activePopup,
  onOpen,
  onClose,
  onDismiss,
  children,
}) {
  const isOpen = activePopup === id;

  return (
    <div
      data-header-popup={id}
      className="relative"
      onMouseEnter={() => onOpen(id)}
      onMouseLeave={onClose}
      onFocus={() => onOpen(id)}
      onBlur={onClose}
      onKeyDown={(event) => handleHeaderPopupKeyDown(event, id, onOpen, onDismiss)}
    >
      <IconButton icon={icon} count={count} onClick={onClick} label={label} countClass={countClass} />
      <div
        className={`absolute right-0 top-full z-[1010] hidden w-72 pt-2 transition md:block ${
          isOpen ? "visible opacity-100" : "invisible opacity-0"
        }`}
      >
        <div className="rounded-xl border border-gray-100 bg-white p-3 shadow-xl">
          {children}
        </div>
      </div>
    </div>
  );
}

function PopupTitle({ title, meta }) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <p className="font-semibold text-[#242414]">{title}</p>
      <span className="rounded-full bg-[#93c57287] px-2 py-1 text-xs text-gray-500">{meta}</span>
    </div>
  );
}

function MiniItemList({ items = [], emptyText, showQuantity = false }) {
  if (!items.length) {
    return <p className="rounded-lg bg-[#93c57287] px-3 py-4 text-center text-xs text-gray-500">{emptyText}</p>;
  }

  return (
    <div className="max-h-56 space-y-2 overflow-y-auto">
      {items.slice(0, 4).map((item) => (
        <div key={item.cartKey || item.id} className="flex gap-2 rounded-lg p-2 hover:bg-[#93c57287]">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[#F7F5EF]">
            {item.imageUrl ? <img src={item.imageUrl} alt="" className="h-full w-full rounded-md object-contain" /> : null}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-[#242414]">{item.name}</p>
            <p className="text-[11px] text-[color:var(--gc-price,#1B332F)]">
              {showQuantity ? <span className="text-gray-500">Qty {item.quantity || 1} - </span> : null}
              {formatCurrency(item.price)}
            </p>
          </div>
        </div>
      ))}
      {items.length > 4 && <p className="px-2 text-[11px] text-gray-500">+{items.length - 4} more</p>}
    </div>
  );
}

function PopupButton({ children, onClick }) {
  return (
    <button onClick={onClick} className="mt-3 w-full rounded-lg bg-[#1B332F] px-3 py-2 text-sm font-semibold text-white hover:bg-[#142621]">
      {children}
    </button>
  );
}

export default Navbar;
