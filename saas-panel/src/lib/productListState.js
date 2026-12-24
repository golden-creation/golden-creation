/** STEP 39-N — preserve Product Management list context across edit/add. */

export function captureProductListState({
  search = "",
  categoryFilter = "",
  brandFilter = "",
  activeFilter = "All",
  activePage = 1,
  scrollY = 0,
} = {}) {
  return {
    search: String(search || ""),
    categoryFilter: categoryFilter === "" || categoryFilter == null ? "" : String(categoryFilter),
    brandFilter: brandFilter === "" || brandFilter == null ? "" : String(brandFilter),
    activeFilter: String(activeFilter || "All"),
    activePage: Math.max(1, Number(activePage) || 1),
    scrollY: Math.max(0, Number(scrollY) || 0),
  };
}

export function readProductListState(locationState) {
  const raw = locationState?.listState;
  if (!raw || typeof raw !== "object") return null;
  return captureProductListState(raw);
}

export function productListReturnState(locationState) {
  const listState = readProductListState(locationState);
  return listState ? { listState } : undefined;
}
