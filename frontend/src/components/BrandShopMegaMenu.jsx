import React from "react";

/**
 * Production Shop by Brand mega-menu: logos, A–Z names, scrollable columns,
 * and the existing green View All panel. Navbar brand dropdowns list brands only.
 */
export default function BrandShopMegaMenu({ item, onNavigate }) {
  const brands = Array.isArray(item?.children) ? item.children : [];

  return (
    <div className="fixed inset-x-4 top-28 z-[3001] grid max-h-[72vh] grid-cols-2 gap-4 overflow-y-auto overscroll-contain rounded-xl bg-white p-4 text-[#242414] shadow-2xl ring-1 ring-black/5 md:grid-cols-[1fr_210px] lg:inset-x-8">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-4" role="menu">
        {!brands.length || brands[0]?.id === "no-brands" || brands[0]?.id === "brand-error" ? (
          <p className="px-3 py-2 text-sm text-gray-500">
            {brands[0]?.title || "No brands available"}
          </p>
        ) : (
          brands.map((brand) => (
            <button
              key={brand.id}
              type="button"
              role="menuitem"
              onClick={() => onNavigate(brand)}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#93c57287] focus:bg-[#93c57287]"
            >
              {brand.icon && <img src={brand.icon} alt="" className="h-5 w-5 rounded object-contain" />}
              <span className="min-w-0 truncate">{brand.title}</span>
            </button>
          ))
        )}
      </div>
      <div className="rounded-lg bg-[#93c57287] p-3">
        {item.image ? (
          <img src={item.image} alt="" className="h-24 w-full rounded-md object-cover" />
        ) : (
          <div className="flex h-24 items-center justify-center rounded-md bg-[#93C57287] text-sm font-semibold text-[#1B332F]">
            {item.title}
          </div>
        )}
        <button type="button" onClick={() => onNavigate(item)} className="mt-3 text-sm font-semibold text-[#1B332F]">
          View all
        </button>
      </div>
    </div>
  );
}

export function BrandMobileItem({ item, onNavigate, depth = 0 }) {
  return (
    <button
      type="button"
      onClick={() => onNavigate(item)}
      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#93C57287] hover:text-[#1B332F]"
      style={{ paddingLeft: `${12 + depth * 16}px` }}
    >
      {item.icon && <img src={item.icon} alt="" className="h-5 w-5 rounded object-contain" />}
      <span className="min-w-0 truncate">{item.title}</span>
    </button>
  );
}
