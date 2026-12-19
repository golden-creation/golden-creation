/** STEP 39-O — preserve Brand Management list context across details/back. */

export function captureBrandListState({
  q = "",
  status = "",
  deleted = "",
  sort = "name",
  page = 1,
  scrollY = 0,
} = {}) {
  return {
    q: String(q || ""),
    status: String(status || ""),
    deleted: String(deleted || ""),
    sort: String(sort || "name"),
    page: Math.max(1, Number(page) || 1),
    scrollY: Math.max(0, Number(scrollY) || 0),
  };
}

export function readBrandListState(locationState) {
  const raw = locationState?.listState;
  if (!raw || typeof raw !== "object") return null;
  return captureBrandListState(raw);
}

export function brandListReturnState(locationState) {
  const listState = readBrandListState(locationState);
  return listState ? { listState } : undefined;
}
