export function membershipBrandId(row = {}) {
  return Number(row.brandId ?? row.brand_id ?? row.id) || 0;
}

export function hasDuplicateBrandMembership(memberships = [], brandId) {
  const id = Number(brandId);
  return (memberships || []).some((row) => membershipBrandId(row) === id);
}

export function addBrandMembership(memberships = [], brand = {}) {
  const brandId = membershipBrandId(brand);
  if (!brandId || hasDuplicateBrandMembership(memberships, brandId)) {
    return { memberships: memberships.slice(), added: false };
  }
  return {
    memberships: [
      ...memberships,
      {
        brandId,
        displayName: "",
        logoOverride: "",
        sortOrder: (memberships.length + 1) * 10,
        visible: true,
        name: brand.name || brand.title || "",
        slug: brand.slug || "",
        logo: brand.logo || "",
      },
    ],
    added: true,
  };
}

export function removeBrandMembership(memberships = [], brandId) {
  const id = Number(brandId);
  return (memberships || []).filter((row) => membershipBrandId(row) !== id);
}

export function updateBrandMembership(memberships = [], brandId, patch = {}) {
  const id = Number(brandId);
  return (memberships || []).map((row) => (membershipBrandId(row) === id ? { ...row, ...patch, brandId: id } : row));
}

export function moveBrandMembership(memberships = [], brandId, direction) {
  const rows = (memberships || []).slice();
  const index = rows.findIndex((row) => membershipBrandId(row) === Number(brandId));
  const nextIndex = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || nextIndex < 0 || nextIndex >= rows.length) return rows;
  const [item] = rows.splice(index, 1);
  rows.splice(nextIndex, 0, item);
  return rows.map((row, order) => ({ ...row, sortOrder: (order + 1) * 10 }));
}

export function filterBrandChoices(brands = [], query = "", memberships = []) {
  const taken = new Set((memberships || []).map(membershipBrandId));
  const needle = String(query || "").trim().toLowerCase();
  return (brands || []).filter((brand) => {
    const id = membershipBrandId(brand);
    if (!id || taken.has(id)) return false;
    if (!needle) return true;
    return `${brand.name || brand.title || ""} ${brand.slug || ""}`.toLowerCase().includes(needle);
  });
}

export function sortMembershipsForDisplay(memberships = [], sortMode = "alphabetical") {
  const rows = (memberships || []).slice();
  if (sortMode === "manual") {
    return rows.sort((left, right) => Number(left.sortOrder || 0) - Number(right.sortOrder || 0));
  }
  return rows.sort((left, right) =>
    String(left.displayName || left.name || "").localeCompare(String(right.displayName || right.name || ""), "en", {
      sensitivity: "base",
      numeric: true,
    })
  );
}
