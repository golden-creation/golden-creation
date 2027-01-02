import { API_BASE_URL, apiRequest, getAdminToken } from "./api";

export async function getAdminDashboard() {
  return apiRequest(
    "/admin/dashboard"
  );
}

export async function getAdminOrders(lifecycle = "confirmed") {
  const params = new URLSearchParams();
  if (lifecycle && lifecycle !== "confirmed") params.set("lifecycle", lifecycle);
  const query = params.toString();
  return apiRequest(`/admin/orders${query ? `?${query}` : ""}`);
}

export async function getAdminStaff() {
  return apiRequest(
    "/admin/staff"
  );
}

export async function getAdminContactEnquiries({ q = "", status = "", page = 1, limit = 50 } = {}) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  params.set("page", page);
  params.set("limit", limit);
  return apiRequest(`/admin/contact-enquiries?${params.toString()}`);
}

export async function updateAdminContactEnquiry(id, payload) {
  return apiRequest(`/admin/contact-enquiries/${id}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getAdminProductRequests({ q = "", status = "", page = 1, limit = 50 } = {}) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  params.set("page", page);
  params.set("limit", limit);
  return apiRequest(`/admin/product-requests?${params.toString()}`);
}

export async function updateAdminProductRequest(id, payload) {
  return apiRequest(`/admin/product-requests/${id}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function bulkSetAvailableOnRequest(ids, enabled) {
  return apiRequest("/admin/products/available-on-request", {
    method: "POST",
    body: JSON.stringify({ ids, enabled }),
  });
}

export async function getAdminOrderDetail(
  id
) {
  return apiRequest(
    `/admin/orders/${id}`
  );
}

export async function getAdminOrderPrint(id, documentType = "order-sheet") {
  const params = new URLSearchParams({ doc: documentType });
  return apiRequest(`/admin/orders/${id}/print?${params.toString()}`);
}

export async function getAdminBulkOrderPrint(ids, documentType = "order-sheet") {
  const params = new URLSearchParams({
    ids: (Array.isArray(ids) ? ids : []).join(","),
    doc: documentType,
  });
  return apiRequest(`/admin/orders/print?${params.toString()}`);
}

async function downloadAdminPrintPdf(path, filename) {
  const token = getAdminToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    let message = "Unable to download the print PDF";
    try {
      const payload = await response.json();
      message = payload?.message || message;
    } catch {
      // Keep the generic message for non-JSON PDF errors.
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadAdminOrderPrintPdf(id, documentType = "order-sheet") {
  const params = new URLSearchParams({ doc: documentType });
  return downloadAdminPrintPdf(
    `/admin/orders/${id}/print.pdf?${params.toString()}`,
    `order-${id}-${documentType}.pdf`
  );
}

export async function downloadAdminBulkOrderPrintPdf(ids, documentType = "order-sheet") {
  const params = new URLSearchParams({
    ids: (Array.isArray(ids) ? ids : []).join(","),
    doc: documentType,
  });
  return downloadAdminPrintPdf(
    `/admin/orders/print.pdf?${params.toString()}`,
    `orders-${documentType}.pdf`
  );
}

export async function getOrderPacking(id) {
  return apiRequest(`/admin/orders/${id}/packing`);
}

export async function saveOrderPacking(id, payload) {
  return apiRequest(`/admin/orders/${id}/packing`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function createAdminOrder(
  order
) {
  return apiRequest(
    "/admin/orders",
    {
      method: "POST",
      body: JSON.stringify(
        order
      ),
    }
  );
}

export async function getAdminStaffProfile(
  id
) {
  return apiRequest(
    `/admin/staff/${id}`
  );
}

export async function createAdminStaff(
  staff
) {
  return apiRequest(
    "/admin/staff",
    {
      method: "POST",
      body: JSON.stringify(
        staff
      ),
    }
  );
}

export async function updateAdminStaff(
  id,
  staff
) {
  return apiRequest(
    `/admin/staff/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(
        staff
      ),
    }
  );
}

export async function deleteAdminStaff(id) {
  return apiRequest(
    `/admin/staff/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getAdminRoles() {
  return apiRequest(
    "/admin/roles"
  );
}

export async function createAdminRole(
  role
) {
  return apiRequest(
    "/admin/roles",
    {
      method: "POST",
      body: JSON.stringify(
        role
      ),
    }
  );
}

export async function getAdminActivity(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      params.set(key, value);
    }
  });

  return apiRequest(
    `/admin/activity${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function searchAdmin(
  query
) {
  return apiRequest(
    `/admin/search?q=${encodeURIComponent(
      query
    )}`
  );
}

export async function getAdminNotifications() {
  return apiRequest(
    "/admin/notifications"
  );
}

export async function markAdminNotificationsRead(
  id
) {
  return apiRequest(
    id
      ? `/admin/notifications/${id}/read`
      : "/admin/notifications/read",
    {
      method: "PUT",
    }
  );
}

export async function getReferralSettings() {
  return apiRequest("/admin/referrals/settings");
}

export async function updateReferralSettings(settings) {
  return apiRequest("/admin/referrals/settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export async function getCommissionRules() {
  return apiRequest("/admin/referrals/commission-rules");
}

export async function saveCommissionRule(rule) {
  const id = rule.id || rule.ruleId;
  return apiRequest(id ? `/admin/referrals/commission-rules/${id}` : "/admin/referrals/commission-rules", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(rule),
  });
}

export async function deleteCommissionRule(id) {
  return apiRequest(`/admin/referrals/commission-rules/${id}`, {
    method: "DELETE",
  });
}

export async function getReferralCustomers() {
  return apiRequest("/admin/referrals/customers");
}

export async function getReferralLedger() {
  return apiRequest("/admin/referrals/ledger");
}

export async function createReferralManualAdjustment(payload) {
  return apiRequest("/admin/referrals/manual-adjustments", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getReferralReports() {
  return apiRequest("/admin/referrals/reports");
}

export async function getAffiliateApplications() {
  return apiRequest("/admin/affiliate-applications");
}

export async function updateAffiliateApplication(id, payload) {
  return apiRequest(`/admin/affiliate-applications/${id}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getAffiliates() {
  return apiRequest("/admin/affiliates");
}

export async function createAffiliate(payload) {
  return apiRequest("/admin/affiliates", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAffiliate(id, payload) {
  return apiRequest(`/admin/affiliates/${id}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getWalletWithdrawals() {
  return apiRequest("/admin/wallet/withdrawals");
}

export async function updateWalletWithdrawal(id, payload) {
  return apiRequest(`/admin/wallet/withdrawals/${id}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getAffiliateDashboard() {
  return apiRequest("/affiliate/dashboard");
}

export async function getAffiliateMe() {
  return apiRequest("/affiliate/me");
}

export async function createAffiliateLink(payload) {
  return apiRequest("/affiliate/links", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createAffiliatePayoutMethod(payload) {
  return apiRequest("/affiliate/wallet/payout-methods", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createAffiliateWithdrawal(payload) {
  return apiRequest("/affiliate/wallet/withdrawals", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getAdminCategories() {
  return apiRequest(
    "/admin/categories"
  );
}

export async function createAdminCategory(
  category
) {
  return apiRequest(
    "/admin/categories",
    {
      method: "POST",
      body: JSON.stringify(
        category
      ),
    }
  );
}

export async function updateAdminCategory(
  id,
  category
) {
  return apiRequest(
    `/admin/categories/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(
        category
      ),
    }
  );
}

export async function deleteAdminCategory(id) {
  return apiRequest(
    `/admin/categories/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function importAdminProducts(
  products,
  options = {}
) {
  return apiRequest(
    "/admin/products/import",
    {
      method: "POST",
      body: JSON.stringify({
        products,
        ...options,
      }),
    }
  );
}

export async function uploadAdminMedia(file, folder = "admin") {
  if (!file) {
    throw new Error("File is required");
  }

  const token = getAdminToken();
  const formData = new FormData();
  formData.append("file", file);
  formData.append("folder", folder);

  const response = await fetch(
    `${API_BASE_URL}/admin/media/upload`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: formData,
    }
  );

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(payload?.message || "Unable to upload media");
  }

  return payload.media;
}

export async function deleteAdminMedia(value) {
  return apiRequest("/admin/media", {
    method: "DELETE",
    body: JSON.stringify(
      /^https?:\/\//i.test(String(value || "")) ? { url: value } : { key: value }
    ),
  });
}

export async function getMediaMigration() {
  return apiRequest("/admin/media/migration");
}

export async function runMediaMigration(limit = 100) {
  return apiRequest("/admin/media/migration/run", {
    method: "POST",
    body: JSON.stringify({ limit }),
  });
}

export async function createAdminVideoUpload(file, folder = "blog-videos") {
  const prepared = await apiRequest("/admin/media/video-upload-url", {
    method: "POST",
    body: JSON.stringify({
      fileName: file.name,
      mimeType: file.type,
      size: file.size,
      folder,
    }),
  });
  const response = await fetch(prepared.media.uploadUrl, {
    method: "PUT",
    headers: prepared.media.headers,
    body: file,
  });
  if (!response.ok) throw new Error("Video upload failed");
  const completed = await apiRequest("/admin/media/video-upload-complete", {
    method: "POST",
    body: JSON.stringify({ key: prepared.media.key }),
  });
  return completed.media;
}

export async function getDriveItems(filters = {}) {
  return apiRequest(withQuery("/admin/drive", filters));
}

export async function createDriveFolder(payload) {
  return apiRequest("/admin/drive/folders", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateDriveFolder(id, payload) {
  return apiRequest(`/admin/drive/folders/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function deleteDriveFolder(id) {
  return apiRequest(`/admin/drive/folders/${id}`, {
    method: "DELETE",
  });
}

export async function uploadDriveFile(file, folderId) {
  if (!file) throw new Error("File is required");

  const token = getAdminToken();
  const formData = new FormData();
  formData.append("file", file);
  if (folderId) formData.append("folderId", folderId);

  const response = await fetch(`${API_BASE_URL}/admin/drive/files`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(payload?.message || "Unable to upload Drive file");
  }

  return payload.file;
}

export async function updateDriveFile(id, payload) {
  return apiRequest(`/admin/drive/files/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function deleteDriveFile(id) {
  return apiRequest(`/admin/drive/files/${id}`, {
    method: "DELETE",
  });
}

export async function getAdminBrands(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  return apiRequest(
    `/admin/brands${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function getAdminBrandDetail(id) {
  return apiRequest(
    `/admin/brands/${id}`
  );
}

export async function createAdminBrand(brand) {
  return apiRequest(
    "/admin/brands",
    {
      method: "POST",
      body: JSON.stringify(brand),
    }
  );
}

export async function updateAdminBrand(id, brand) {
  return apiRequest(
    `/admin/brands/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(brand),
    }
  );
}

export async function updateAdminBrandStatus(id, status) {
  return apiRequest(
    `/admin/brands/${id}/status`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }
  );
}

export async function updateAdminBrandFeatured(id, featured) {
  return apiRequest(
    `/admin/brands/${id}/featured`,
    {
      method: "PATCH",
      body: JSON.stringify({ featured }),
    }
  );
}

export async function deleteAdminBrand(id) {
  return apiRequest(
    `/admin/brands/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function restoreAdminBrand(id) {
  return apiRequest(
    `/admin/brands/${id}/restore`,
    {
      method: "PUT",
    }
  );
}

export async function getAdminTags(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  return apiRequest(
    `/admin/tags${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function createAdminTag(tag) {
  return apiRequest(
    "/admin/tags",
    {
      method: "POST",
      body: JSON.stringify(tag),
    }
  );
}

export async function updateAdminTag(id, tag) {
  return apiRequest(
    `/admin/tags/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(tag),
    }
  );
}

export async function updateAdminTagStatus(id, status) {
  return apiRequest(
    `/admin/tags/${id}/status`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }
  );
}

export async function deleteAdminTag(id) {
  return apiRequest(
    `/admin/tags/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function bulkDeleteAdminTags(ids) {
  return apiRequest(
    "/admin/tags/bulk-delete",
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    }
  );
}

export async function getAdminCollections(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  return apiRequest(
    `/admin/collections${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function getAdminCollectionDetail(id) {
  return apiRequest(
    `/admin/collections/${id}`
  );
}

export async function createAdminCollection(collection) {
  return apiRequest(
    "/admin/collections",
    {
      method: "POST",
      body: JSON.stringify(collection),
    }
  );
}

export async function updateAdminCollection(id, collection) {
  return apiRequest(
    `/admin/collections/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(collection),
    }
  );
}

export async function updateAdminCollectionStatus(id, status) {
  return apiRequest(
    `/admin/collections/${id}/status`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }
  );
}

export async function deleteAdminCollection(id) {
  return apiRequest(
    `/admin/collections/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function previewAdminCollection(collection) {
  return apiRequest(
    "/admin/collections/preview",
    {
      method: "POST",
      body: JSON.stringify(collection),
    }
  );
}

/** STEP 39-M / 39-O2 — Homepage product sections */
export async function getAdminHomepageBestsellers() {
  return apiRequest("/admin/homepage/bestsellers");
}

export async function saveAdminHomepageBestsellers(payload) {
  return apiRequest("/admin/homepage/bestsellers", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getAdminHomepageSections() {
  return apiRequest("/admin/homepage/sections");
}

export async function getAdminHomepageSection(sectionKey) {
  return apiRequest(`/admin/homepage/sections/${encodeURIComponent(sectionKey)}`);
}

/** STEP 40-A — Homepage hero / curated image slots */
export async function getAdminHomepageImages() {
  return apiRequest("/admin/homepage/images");
}

export async function getAdminHomepageImage(slotKey) {
  return apiRequest(`/admin/homepage/images/${encodeURIComponent(slotKey)}`);
}

export async function saveAdminHomepageImage(slotKey, payload) {
  return apiRequest(`/admin/homepage/images/${encodeURIComponent(slotKey)}`, {
    method: "PUT",
    body: JSON.stringify(payload || {}),
  });
}

export async function uploadAdminHomepageImage(slotKey, file) {
  if (!file) throw new Error("File is required");
  const token = getAdminToken();
  const formData = new FormData();
  formData.append("file", file);
  const response = await fetch(
    `${API_BASE_URL}/admin/homepage/images/${encodeURIComponent(slotKey)}/upload`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: formData,
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.message || "Unable to upload homepage image");
  }
  return payload.media;
}

export async function getAdminHomepageImageLibrary(params = {}) {
  const query = new URLSearchParams();
  if (params.slot) query.set("slot", params.slot);
  if (params.q) query.set("q", params.q);
  if (params.limit) query.set("limit", String(params.limit));
  const suffix = query.toString() ? `?${query}` : "";
  return apiRequest(`/admin/homepage/images/library${suffix}`);
}

export async function saveAdminHomepageSection(sectionKey, payload) {
  return apiRequest(`/admin/homepage/sections/${encodeURIComponent(sectionKey)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getAdminMenus(options = {}) {
  const params = new URLSearchParams();
  if (options.includeDeleted) params.set("includeDeleted", "1");
  const query = params.toString() ? `?${params.toString()}` : "";
  return apiRequest(`/admin/menus${query}`);
}

export async function getAdminMenuReferences() {
  return apiRequest(
    "/admin/menus/references"
  );
}

export async function createAdminMenu(menu) {
  return apiRequest(
    "/admin/menus",
    {
      method: "POST",
      body: JSON.stringify(menu),
    }
  );
}

export async function updateAdminMenu(id, menu) {
  return apiRequest(
    `/admin/menus/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(menu),
    }
  );
}

export async function reorderAdminMenus(items) {
  return apiRequest(
    "/admin/menus/reorder",
    {
      method: "PUT",
      body: JSON.stringify({ items }),
    }
  );
}

export async function duplicateAdminMenu(id) {
  return apiRequest(
    `/admin/menus/${id}/duplicate`,
    {
      method: "POST",
    }
  );
}

export async function deleteAdminMenu(id) {
  return apiRequest(
    `/admin/menus/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function restoreAdminMenu(id) {
  return apiRequest(`/admin/menus/${id}/restore`, {
    method: "POST",
  });
}

export async function getAdminMenuBrands(id) {
  return apiRequest(`/admin/menus/${id}/brands`);
}

export async function updateAdminMenuBrands(id, payload) {
  return apiRequest(`/admin/menus/${id}/brands`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getAdminCorporateEnquiries(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });

  return apiRequest(
    `/admin/corporate-enquiries${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function getAdminCorporateEnquiryDetail(id) {
  return apiRequest(
    `/admin/corporate-enquiries/${id}`
  );
}

export async function updateAdminCorporateEnquiry(id, enquiry) {
  return apiRequest(
    `/admin/corporate-enquiries/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(enquiry),
    }
  );
}

export async function getAdminBundles() {
  return apiRequest(
    "/admin/bundles"
  );
}

export async function getAdminBundleDetail(id) {
  return apiRequest(
    `/admin/bundles/${id}`
  );
}

export async function createAdminBundle(bundle) {
  return apiRequest(
    "/admin/bundles",
    {
      method: "POST",
      body: JSON.stringify(bundle),
    }
  );
}

export async function updateAdminBundle(id, bundle) {
  return apiRequest(
    `/admin/bundles/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(bundle),
    }
  );
}

export async function deleteAdminBundle(id) {
  return apiRequest(
    `/admin/bundles/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getFreePenRegistrations(query = "") {
  return apiRequest(`/admin/free-pen-registrations${query ? `?${query}` : ""}`);
}

export async function getAdminCustomers() {
  return apiRequest(
    "/admin/customers"
  );
}

export async function getAdminCustomerDetail(
  id
) {
  return apiRequest(
    `/admin/customers/${id}`
  );
}

export async function createAdminCustomer(
  customer
) {
  return apiRequest(
    "/admin/customers",
    {
      method: "POST",
      body: JSON.stringify(
        customer
      ),
    }
  );
}

export async function deleteAdminCustomer(
  id
) {
  return apiRequest(
    `/admin/customers/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getAdminInventory() {
  return apiRequest(
    "/admin/inventory"
  );
}

export async function getAdminGodowns() {
  return apiRequest(
    "/admin/godowns"
  );
}

export async function getAdminWarehouse() {
  return apiRequest(
    "/admin/warehouse"
  );
}

export async function createWarehouseStock(
  stock
) {
  return apiRequest(
    "/admin/warehouse/stock",
    {
      method: "POST",
      body: JSON.stringify(
        stock
      ),
    }
  );
}

export async function createWarehouseProduct(
  product
) {
  return apiRequest(
    "/admin/warehouse/products",
    {
      method: "POST",
      body: JSON.stringify(
        product
      ),
    }
  );
}

export async function syncWarehouseProducts(
  warehouseId
) {
  return apiRequest(
    "/admin/warehouse/sync-products",
    {
      method: "POST",
      body: JSON.stringify({
        warehouseId,
      }),
    }
  );
}

export async function createWarehouseMovement(
  movement
) {
  return apiRequest(
    "/admin/warehouse/movements",
    {
      method: "POST",
      body: JSON.stringify(
        movement
      ),
    }
  );
}

export async function updateWarehouseSheet(
  warehouseId,
  sheet
) {
  return apiRequest(
    `/admin/warehouse/${warehouseId}/sheet`,
    {
      method: "PUT",
      body: JSON.stringify(
        sheet
      ),
    }
  );
}

export async function syncWarehouseSheet(
  warehouseId
) {
  return apiRequest(
    `/admin/warehouse/${warehouseId}/sync-sheet`,
    {
      method: "POST",
    }
  );
}

export async function approveWarehouseMovement(
  id,
  status
) {
  return apiRequest(
    `/admin/warehouse/movements/${id}/approval`,
    {
      method: "PUT",
      body: JSON.stringify({
        status,
      }),
    }
  );
}

export async function getAdminSuppliers() {
  return apiRequest(
    "/admin/suppliers"
  );
}

export async function createAdminSupplier(
  supplier
) {
  return apiRequest(
    "/admin/suppliers",
    {
      method: "POST",
      body: JSON.stringify(
        supplier
      ),
    }
  );
}

export async function updateAdminSupplier(
  id,
  supplier
) {
  return apiRequest(
    `/admin/suppliers/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(
        supplier
      ),
    }
  );
}

export async function deleteAdminSupplier(
  id
) {
  return apiRequest(
    `/admin/suppliers/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getAdminStoreSettings() {
  return apiRequest(
    "/admin/store-settings"
  );
}

export async function updateAdminStoreSetting(
  key,
  value
) {
  return apiRequest(
    `/admin/store-settings/${key}`,
    {
      method: "PUT",
      body: JSON.stringify({
        value,
      }),
    }
  );
}

export async function getAdminTaxRules() {
  return apiRequest(
    "/admin/tax-rules"
  );
}

export async function createAdminTaxRule(
  rule
) {
  return apiRequest(
    "/admin/tax-rules",
    {
      method: "POST",
      body: JSON.stringify(
        rule
      ),
    }
  );
}

export async function updateAdminTaxRule(
  id,
  rule
) {
  return apiRequest(
    `/admin/tax-rules/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(
        rule
      ),
    }
  );
}

export async function deleteAdminTaxRule(
  id
) {
  return apiRequest(
    `/admin/tax-rules/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getAdminShipping() {
  return apiRequest(
    "/admin/shipping"
  );
}

export async function savePackagingAllowance(settings) {
  return apiRequest("/admin/shipping/packaging-allowance", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

const delhiveryMutations = new Set();

async function withDelhiveryMutation(key, action) {
  if (delhiveryMutations.has(key)) {
    const error = new Error("This Delhivery action is already in progress.");
    error.code = "DELHIVERY_MUTATION_PENDING";
    throw error;
  }
  delhiveryMutations.add(key);
  try {
    return await action();
  } finally {
    delhiveryMutations.delete(key);
  }
}

export async function getDelhiveryTracking(id, options = {}) {
  const live = options.live === true ? "?live=1" : "";
  return apiRequest(`/admin/delhivery/shipments/${id}/tracking${live}`);
}

export async function bookDelhiveryShipment(orderNumber, mode) {
  return withDelhiveryMutation(`book:${orderNumber}`, () => apiRequest("/admin/delhivery/bookings", {
    method: "POST",
    body: JSON.stringify({ orderNumber, mode, bookingMode: "live" }),
  }));
}

export async function bookMockDelhiveryShipment(orderNumber, mode) {
  return withDelhiveryMutation(`book-mock:${orderNumber}`, () => apiRequest("/admin/delhivery/bookings", {
    method: "POST",
    body: JSON.stringify({ orderNumber, mode, bookingMode: "mock", mock: { local: true } }),
  }));
}

export async function listDelhiveryNdrActions(filters = {}) {
  const params = new URLSearchParams();
  if (filters.shipmentId) params.set("shipmentId", String(filters.shipmentId));
  if (filters.limit) params.set("limit", String(filters.limit));
  const query = params.toString();
  return apiRequest(`/admin/delhivery/ndr${query ? `?${query}` : ""}`);
}

export async function submitDelhiveryNdrAction(id, { action = "", confirm = false } = {}) {
  return withDelhiveryMutation(`ndr:${id}:${action}`, () => apiRequest(`/admin/delhivery/shipments/${id}/ndr`, {
    method: "POST",
    body: JSON.stringify({ action, confirm: confirm === true }),
  }));
}

export async function reconcileDelhiveryNdrAction(id) {
  return withDelhiveryMutation(`ndr-reconcile:${id}`, () => apiRequest(`/admin/delhivery/ndr/${id}/reconcile`, {
    method: "POST",
    body: JSON.stringify({ confirm: true }),
  }));
}

export async function listDelhiveryCancellations(filters = {}) {
  const params = new URLSearchParams();
  if (filters.shipmentId) params.set("shipmentId", String(filters.shipmentId));
  if (filters.limit) params.set("limit", String(filters.limit));
  const query = params.toString();
  return apiRequest(`/admin/delhivery/cancellations${query ? `?${query}` : ""}`);
}

export async function cancelDelhiveryShipment(id, { confirm = false } = {}) {
  return withDelhiveryMutation(`cancel:${id}`, async () => {
    const result = await apiRequest(`/admin/delhivery/shipments/${id}/cancel`, {
      method: "POST",
      body: JSON.stringify({ confirm: confirm === true }),
    });
    if (result?.cancelled === true && result?.cancellationResponseContractVerified !== true) {
      const error = new Error("Cancellation was not confirmed.");
      error.code = result.code || "CANCELLATION_OUTCOME_UNCONFIRMED";
      throw error;
    }
    return result;
  });
}

export async function cancelMockDelhiveryShipment(id) {
  return withDelhiveryMutation(`cancel-mock:${id}`, () => apiRequest(`/admin/delhivery/shipments/${id}/cancel`, {
    method: "POST",
    body: JSON.stringify({ confirm: true, mock: { success: true } }),
  }));
}

const OFFICIAL_LABEL_SIZES = new Set(["A4", "4R", "4x6"]);
const OFFICIAL_LABEL_ACTIONS = new Set(["download", "preview", "print", "reprint"]);
const labelRequests = new Map();

export async function downloadDelhiveryLabel(id, options = {}) {
  const official = Boolean(options.size || options.action);
  const size = String(options.size || "").trim();
  const action = String(options.action || "download").trim().toLowerCase();
  if (official && (!OFFICIAL_LABEL_SIZES.has(size) || !OFFICIAL_LABEL_ACTIONS.has(action))) {
    const error = new Error("Label size or action is not supported.");
    error.code = "LABEL_SIZE_INVALID";
    throw error;
  }
  const key = `label:${id}`;
  if (labelRequests.has(key)) {
    const error = new Error("A label request is already in progress for this shipment.");
    error.code = "LABEL_DOWNLOAD_IN_PROGRESS";
    throw error;
  }
  labelRequests.set(key, size || "mock");
  try {
    const token = getAdminToken();
    const params = official ? `?${new URLSearchParams({ size, action }).toString()}` : "";
    const response = await fetch(`${API_BASE_URL}/admin/delhivery/shipments/${id}/label${params}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const contentType = String(response.headers.get("content-type") || "");
    if (contentType.includes("application/pdf")) {
      if (!response.ok) {
        const error = new Error("The shipping label could not be downloaded.");
        error.status = response.status;
        throw error;
      }
      return {
        kind: "pdf",
        mock: response.headers.get("X-Delhivery-Label") === "MOCK-TEST-ONLY",
        official: response.headers.get("X-Delhivery-Label") === "OFFICIAL-PROVIDER-PDF",
        blob: await response.blob(),
      };
    }
    const data = await response.json().catch(() => ({ message: "Label response was not valid." }));
    if (!response.ok) {
      const error = new Error(data?.message || "Label is unavailable.");
      error.status = response.status;
      error.code = data?.code || null;
      throw error;
    }
    return { kind: "json", ...data };
  } finally {
    labelRequests.delete(key);
  }
}

export function openOfficialLabelBlob(result, { id, size, action }) {
  if (result?.kind !== "pdf" || result.official !== true || result.mock === true) {
    const error = new Error(result?.code || "The shipping label was not an official Delhivery PDF.");
    error.code = result?.code || "LABEL_UNAVAILABLE";
    throw error;
  }
  const url = URL.createObjectURL(result.blob);
  const filename = size === "4R" || size === "4x6" ? `delhivery-label-${id}-4R.pdf` : `delhivery-label-${id}-A4.pdf`;
  if (action === "download") {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } else {
    const preview = window.open(url, "_blank", "noopener");
    if (!preview) {
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
    }
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  return filename;
}

export async function listDelhiveryReconciliation() {
  return apiRequest("/admin/delhivery/reconciliation");
}

export async function reviewDelhiveryReconciliation(id) {
  return apiRequest(`/admin/delhivery/reconciliation/${id}/review`, { method: "POST", body: JSON.stringify({}) });
}

export async function updateCourierExpense(id, payload) {
  return apiRequest(`/admin/delhivery/expenses/${id}`, { method: "PUT", body: JSON.stringify(payload) });
}

export async function previewDelhiveryBooking(orderNumber, parcel = {}) {
  const params = new URLSearchParams({ orderNumber, ...parcel });
  return apiRequest(`/admin/delhivery/preview?${params.toString()}`);
}

export async function listDelhiveryShipments(filters = {}) {
  const params = new URLSearchParams(filters);
  return apiRequest(`/admin/delhivery/shipments?${params.toString()}`);
}

export async function previewDelhiveryLabels(ids, printSize = "A4") {
  return apiRequest("/admin/delhivery/labels/preview", { method: "POST", body: JSON.stringify({ ids, printSize }) });
}

export async function previewDelhiveryPickup(payload) {
  return apiRequest("/admin/delhivery/pickups/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function submitDelhiveryPickup(payload) {
  return apiRequest("/admin/delhivery/pickups", { method: "POST", body: JSON.stringify(payload) });
}

export async function listDelhiveryPickupRequests(filter = {}) {
  const query = new URLSearchParams(filter);
  return apiRequest(`/admin/delhivery/pickups?${query}`);
}

export async function previewDelhiveryPickupReconciliation(payload) {
  return apiRequest("/admin/delhivery/pickups/reconciliation/preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function reconcileDelhiveryPickup(id, payload) {
  return apiRequest(`/admin/delhivery/pickups/${id}/reconcile`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function previewDelhiveryPolicy(payload) {
  return apiRequest("/admin/delhivery/policy/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function reportDelhiveryExpenses(rows) {
  return apiRequest("/admin/delhivery/policy/expenses", { method: "POST", body: JSON.stringify({ rows }) });
}

export async function listCourierExpenses(filter = {}) {
  const query = new URLSearchParams(filter);
  return apiRequest(`/admin/delhivery/expenses?${query}`);
}

export async function saveCourierExpense(payload) {
  return apiRequest("/admin/delhivery/expenses", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewDelhiveryLifecycle(payload) {
  return apiRequest("/admin/delhivery/lifecycle/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function listDelhiveryNotifications(filters = {}) {
  const params = new URLSearchParams();
  if (filters.channel) params.set("channel", filters.channel);
  if (filters.status) params.set("status", filters.status);
  if (filters.q) params.set("q", filters.q);
  if (filters.limit) params.set("limit", String(filters.limit));
  const query = params.toString();
  return apiRequest(`/admin/delhivery/notifications${query ? `?${query}` : ""}`);
}

export async function retryDelhiveryNotification(id, payload = {}) {
  return apiRequest(`/admin/delhivery/notifications/${id}/retry`, {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

export async function previewDelhiveryAccounts(payload) {
  return apiRequest("/admin/delhivery/accounts/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewDelhiveryWalletImport(payload) {
  return apiRequest("/admin/delhivery/finance/wallet/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewDelhiveryWalletReportUpload(file) {
  const body = new FormData();
  body.append("file", file);
  return apiRequest("/admin/delhivery/finance/wallet/preview-xlsx", { method: "POST", body });
}

export async function getDelhiveryFinanceDashboard(filter = {}) {
  const query = new URLSearchParams(filter);
  return apiRequest(`/admin/delhivery/finance/dashboard?${query}`);
}

export async function previewDelhiveryBankCreditMatch(payload) {
  return apiRequest("/admin/delhivery/finance/bank-credits/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewDelhiveryOfficialFinance(kind, files = {}, metadata = {}) {
  const body = new FormData();
  body.append("kind", kind);
  for (const [key, value] of Object.entries(metadata)) {
    if (String(value ?? "").trim()) body.append(key, String(value).trim());
  }
  for (const [key, file] of Object.entries(files)) {
    if (file) body.append(key, file);
  }
  return apiRequest("/admin/delhivery/finance/official/preview", { method: "POST", body });
}

export async function previewDelhiveryOfficialBankReconciliation(payload) {
  return apiRequest("/admin/delhivery/finance/official/bank-reconciliation/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function importDelhiveryOfficialFinance(kind, files = {}, metadata = {}, previewFingerprint = "") {
  const body = new FormData();
  body.append("kind", kind);
  body.append("confirm", "true");
  body.append("previewFingerprint", previewFingerprint);
  for (const [key, value] of Object.entries(metadata)) {
    if (String(value ?? "").trim()) body.append(key, String(value).trim());
  }
  for (const [key, file] of Object.entries(files)) {
    if (file) body.append(key, file);
  }
  return apiRequest("/admin/delhivery/finance/official/import", { method: "POST", body });
}

export async function resolveDelhiveryOfficialWalletOverlap(payload) {
  return apiRequest("/admin/delhivery/finance/official/overlap/resolve", { method: "POST", body: JSON.stringify(payload) });
}

export async function listDelhiveryOfficialFinanceImports(filter = {}) {
  return apiRequest(`/admin/delhivery/finance/official/imports?${new URLSearchParams(filter)}`);
}

export async function listDelhiveryOfficialFinanceDiscrepancies(filter = {}) {
  return apiRequest(`/admin/delhivery/finance/official/discrepancies?${new URLSearchParams(filter)}`);
}

export async function listDelhiveryOfficialFinanceLedger(filter = {}) {
  return apiRequest(`/admin/delhivery/finance/official/ledger?${new URLSearchParams(filter)}`);
}

export async function importDelhiveryWallet(payload) {
  return apiRequest("/admin/delhivery/finance/wallet/import", { method: "POST", body: JSON.stringify(payload) });
}

export async function listDelhiveryWalletTransactions(filter = {}) {
  const query = new URLSearchParams(filter);
  return apiRequest(`/admin/delhivery/finance/wallet?${query}`);
}

export async function previewDelhiverySettlementImport(payload) {
  return apiRequest("/admin/delhivery/finance/settlements/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function importDelhiverySettlements(payload) {
  return apiRequest("/admin/delhivery/finance/settlements/import", { method: "POST", body: JSON.stringify(payload) });
}

export async function listDelhiveryCodReceivables(filter = {}) {
  const query = new URLSearchParams(filter);
  return apiRequest(`/admin/delhivery/finance/cod-receivables?${query}`);
}

export async function listDelhiverySettlementDiscrepancies() {
  return apiRequest("/admin/delhivery/finance/discrepancies");
}

export async function previewDelhiveryInvoiceImport(payload) {
  return apiRequest("/admin/delhivery/finance/invoices/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function importDelhiveryInvoices(payload) {
  return apiRequest("/admin/delhivery/finance/invoices/import", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewDelhiveryReturns(payload) {
  return apiRequest("/admin/delhivery/returns/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewDelhiveryReverseBooking(payload) {
  return apiRequest("/admin/delhivery/returns/reverse/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function bookDelhiveryReversePickup(payload) {
  return withDelhiveryMutation(`reverse:${payload?.returnRequestId || ""}`, () => apiRequest("/admin/delhivery/returns/reverse/book", {
    method: "POST",
    body: JSON.stringify(payload),
  }));
}

export async function previewDelhiveryTracking(events) {
  return apiRequest("/admin/delhivery/tracking/preview", { method: "POST", body: JSON.stringify({ events }) });
}

export async function previewDelhiveryManifest(ids) {
  return apiRequest("/admin/delhivery/manifests/preview", { method: "POST", body: JSON.stringify({ ids }) });
}

export async function saveDelhiveryManifest(ids, { testOnly = false, reference = "" } = {}) {
  return apiRequest("/admin/delhivery/manifests", { method: "POST", body: JSON.stringify({ ids, testOnly, reference }) });
}

export async function listDelhiveryManifests() {
  return apiRequest("/admin/delhivery/manifests");
}

export async function getDelhiveryStatus() {
  return apiRequest("/admin/delhivery/status");
}

export async function checkDelhiveryPins(pin) {
  return apiRequest("/admin/delhivery/serviceability", { method: "POST", body: JSON.stringify({ pin }) });
}

export async function calculateDelhiveryWeight(payload) {
  return apiRequest("/admin/delhivery/weight", { method: "POST", body: JSON.stringify(payload) });
}

export async function quoteDelhiveryAdminShipping(payload) {
  return apiRequest("/admin/delhivery/quote", { method: "POST", body: JSON.stringify(payload) });
}

export async function getDelhiveryAudit(params) {
  return apiRequest(`/admin/delhivery/audit?${new URLSearchParams(params)}`);
}

export async function createShippingRule(
  rule
) {
  return apiRequest(
    "/admin/shipping/rules",
    {
      method: "POST",
      body: JSON.stringify(
        rule
      ),
    }
  );
}

export async function updateShippingRule(
  id,
  rule
) {
  return apiRequest(
    `/admin/shipping/rules/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(
        rule
      ),
    }
  );
}

export async function deleteShippingRule(
  id
) {
  return apiRequest(
    `/admin/shipping/rules/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getAdminPayments() {
  return apiRequest(
    "/admin/payments"
  );
}

export async function getUncertainPaymentHolds() {
  return apiRequest("/admin/payments/uncertain-holds");
}

export async function recheckUncertainPaymentHold(orderNumber) {
  return apiRequest(`/admin/payments/uncertain-holds/${encodeURIComponent(orderNumber)}/recheck`, {
    method: "POST",
  });
}

export async function getPaymentSettings() {
  return apiRequest("/admin/payment-settings");
}

export async function saveShippingContribution(settings) {
  return apiRequest("/admin/payment-settings/shipping-contribution", { method: "PUT", body: JSON.stringify(settings) });
}

export async function updatePaymentSettings(settings) {
  return apiRequest("/admin/payment-settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export async function savePartialCodRule(rule) {
  return apiRequest("/admin/payment-settings/partial-cod-rules", {
    method: "POST",
    body: JSON.stringify(rule),
  });
}

export async function deletePartialCodRule(id) {
  return apiRequest(`/admin/payment-settings/partial-cod-rules/${id}`, {
    method: "DELETE",
  });
}

export async function updateGstReturnStatus(
  id,
  status
) {
  return apiRequest(
    `/admin/payments/gst-return/${id}`,
    {
      method: "PUT",
      body: JSON.stringify({
        status,
      }),
    }
  );
}

export async function getAdminDiscounts(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      params.set(key, value);
    }
  });

  return apiRequest(
    `/admin/discounts${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function getAdminDiscountDetail(id) {
  return apiRequest(
    `/admin/discounts/${id}`
  );
}

export async function createAdminDiscount(discount) {
  return apiRequest(
    "/admin/discounts",
    {
      method: "POST",
      body: JSON.stringify(discount),
    }
  );
}

export async function updateAdminDiscount(id, discount) {
  return apiRequest(
    `/admin/discounts/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(discount),
    }
  );
}

export async function updateAdminDiscountStatus(id, status) {
  return apiRequest(
    `/admin/discounts/${id}/status`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }
  );
}

export async function duplicateAdminDiscount(id) {
  return apiRequest(
    `/admin/discounts/${id}/duplicate`,
    {
      method: "POST",
    }
  );
}

export async function deleteAdminDiscount(id) {
  return apiRequest(
    `/admin/discounts/${id}`,
    {
      method: "DELETE",
    }
  );
}

export async function getAdminDiscountAnalytics(filters = {}) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      params.set(key, value);
    }
  });

  return apiRequest(
    `/admin/discounts/analytics${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function downloadAdminDiscountsCsv() {
  const token = getAdminToken();
  const response = await fetch(
    `${API_BASE_URL}/admin/discounts/export`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error("Unable to export discounts");
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "discounts.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function updateAdminOrderStatus(
  id,
  status,
  payload = {}
) {
  return apiRequest(
    `/admin/orders/${id}/status`,
    {
      method: "PUT",
      body: JSON.stringify({
        status,
        ...payload,
      }),
    }
  );
}

export async function getAdminReports(
  filters = {}
) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(
    ([key, value]) => {
      if (value) {
        params.set(key, value);
      }
    }
  );

  return apiRequest(
    `/admin/reports${params.toString() ? `?${params.toString()}` : ""}`
  );
}

export async function getAdminBilling() {
  return apiRequest(
    "/admin/billing"
  );
}

export async function createAdminInvoice(
  invoice
) {
  return apiRequest(
    "/admin/billing",
    {
      method: "POST",
      body: JSON.stringify(
        invoice
      ),
    }
  );
}

export async function sendAdminBill(
  id,
  payload
) {
  return apiRequest(
    `/admin/billing/${id}/send`,
    {
      method: "POST",
      body: JSON.stringify(
        payload
      ),
    }
  );
}

export async function downloadAdminBillPdf(
  id
) {
  const token = getAdminToken();
  const response = await fetch(
    `${API_BASE_URL}/admin/billing/${id}/pdf`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok) {
    let message = "Unable to download bill PDF";

    try {
      const payload = await response.json();
      message = payload?.message || message;
    } catch {
      // Keep the generic message for non-JSON PDF errors.
    }

    throw new Error(message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `bill-${id}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function getAdminBlog() {
  return apiRequest(
    "/admin/blog"
  );
}

export async function createAdminBlogPost(
  post
) {
  return apiRequest(
    "/admin/blog",
    {
      method: "POST",
      body: JSON.stringify(
        post
      ),
    }
  );
}

export async function deleteAdminBlogPost(
  id
) {
  return apiRequest(
    `/admin/blog/${id}`,
    {
      method: "DELETE",
    }
  );
}

function withQuery(path, filters = {}) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") params.set(key, value);
  });
  return `${path}${params.toString() ? `?${params.toString()}` : ""}`;
}

export async function getAdminLookup(type, filters = {}) {
  return apiRequest(withQuery(`/admin/lookups/${type}`, filters));
}

export async function getCatalogInventory(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/catalog", filters));
}

export async function getInventoryReconciliation(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/reconciliation", filters));
}

async function inventoryUpload(path, file, fields = {}) {
  const token = getAdminToken();
  const formData = new FormData();
  formData.append("file", file);
  Object.entries(fields).forEach(([key, value]) => {
    if (value !== undefined && value !== null) formData.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  });
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || "Inventory workbook request failed");
  return payload;
}

export async function inspectBusyRegisterWorkbook(file) {
  return inventoryUpload("/admin/inventory/busy-register/inspect", file);
}

export async function previewBusyRegisterWorkbook(file, fields) {
  return inventoryUpload("/admin/inventory/busy-register/preview", file, fields);
}

export async function confirmBusyRegisterWorkbook(file, payload) {
  return inventoryUpload("/admin/inventory/busy-register/confirm", file, payload);
}

export async function getBusyRegisterHistory(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/busy-register/history", filters));
}

async function downloadRegisterFile(path, fileName) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${getAdminToken()}` },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || "Unable to download register workbook");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadBusyRegisterCorrection(previewToken, file, fields = {}) {
  const fileName = fields.importType === "sales"
    ? "sales-register-correction.xlsx"
    : fields.importType === "delivery_challan"
      ? "delivery-challan-correction.xlsx"
      : "purchase-register-correction.xlsx";
  if (file) {
    return downloadInventoryWorkbook("/admin/inventory/busy-register/correction", fileName, {
      method: "POST",
      file,
      fields: { ...fields, previewToken },
    });
  }
  return downloadRegisterFile(`/admin/inventory/busy-register/correction?previewToken=${encodeURIComponent(previewToken || "")}`, fileName);
}

export async function downloadWarehouseCorrection(file, fields = {}) {
  return downloadInventoryWorkbook("/admin/inventory/warehouse/correction", "warehouse-correction.xlsx", {
    method: "POST",
    file,
    fields,
  });
}

export async function downloadBusyRegisterExport(importType) {
  return downloadRegisterFile(`/admin/inventory/busy-register/export?importType=${encodeURIComponent(importType || "")}`, "busy-register-history.xlsx");
}

export async function openBtcCases() {
  return apiRequest("/admin/inventory/btc/open", { method: "POST", body: JSON.stringify({}) });
}

export async function getBtcCases(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/btc/cases", filters));
}

export async function getBtcCase(id) {
  return apiRequest(`/admin/inventory/btc/cases/${id}`);
}

export async function saveBtcAllocations(id, payload) {
  return apiRequest(`/admin/inventory/btc/cases/${id}/allocations`, { method: "POST", body: JSON.stringify(payload) });
}

export async function approveBtcCase(id) {
  return apiRequest(`/admin/inventory/btc/cases/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function rejectBtcCase(id, reason = "") {
  return apiRequest(`/admin/inventory/btc/cases/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function confirmBtcPosting(id, notes = "") {
  return apiRequest(`/admin/inventory/btc/cases/${id}/confirm-posting`, { method: "POST", body: JSON.stringify({ notes }) });
}

export async function resolveBtcCase(id) {
  return apiRequest(`/admin/inventory/btc/cases/${id}/resolve`, { method: "POST", body: JSON.stringify({}) });
}

export async function downloadBtcExport() {
  return downloadRegisterFile("/admin/inventory/btc/export", "btc-reconciliation.xlsx");
}

export async function getTransferCatalog(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/transfers/catalog", filters));
}

export async function getTransfers(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/transfers", filters));
}

export async function getTransfer(id) {
  return apiRequest(`/admin/inventory/transfers/${id}`);
}

export async function saveTransfer(payload) {
  return apiRequest("/admin/inventory/transfers", { method: "POST", body: JSON.stringify(payload) });
}

export async function submitTransfer(id) {
  return apiRequest(`/admin/inventory/transfers/${id}/submit`, { method: "POST", body: JSON.stringify({}) });
}

export async function approveTransfer(id) {
  return apiRequest(`/admin/inventory/transfers/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function rejectTransfer(id, reason = "") {
  return apiRequest(`/admin/inventory/transfers/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function cancelTransfer(id, reason = "") {
  return apiRequest(`/admin/inventory/transfers/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function completeTransfer(id) {
  return apiRequest(`/admin/inventory/transfers/${id}/complete`, { method: "POST", body: JSON.stringify({}) });
}

export async function downloadTransferExport() {
  return downloadRegisterFile("/admin/inventory/transfers/export", "stock-transfers.xlsx");
}

export async function getStockTransferCatalog(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/stock-transfers/catalog", filters));
}

export async function previewStockTransferMovement(payload) {
  return apiRequest("/admin/inventory/stock-transfers/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function getStockTransferMovements() {
  return apiRequest("/admin/inventory/stock-transfers");
}

export async function saveStockTransferMovement(payload) {
  return apiRequest("/admin/inventory/stock-transfers", { method: "POST", body: JSON.stringify(payload) });
}

export async function getStockTransferMovement(id) {
  return apiRequest(`/admin/inventory/stock-transfers/${id}`);
}

export async function submitStockTransferMovement(id) {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/submit`, { method: "POST", body: JSON.stringify({}) });
}

export async function approveStockTransferMovement(id) {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function dispatchStockTransferMovement(id) {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/dispatch`, { method: "POST", body: JSON.stringify({}) });
}

export async function receiveStockTransferMovement(id, receipts = []) {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/receive`, { method: "POST", body: JSON.stringify({ receipts }) });
}

export async function rejectStockTransferMovement(id, reason = "") {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function cancelStockTransferMovement(id, reason = "") {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function simulateStockTransferMovement(id) {
  return apiRequest(`/admin/inventory/stock-transfers/${id}/simulate`, { method: "POST", body: JSON.stringify({}) });
}

export async function downloadStockTransferSheet() {
  return downloadRegisterFile("/admin/inventory/stock-transfers/report", "stock-transfer-sheet.xlsx");
}

export async function previewInventoryAdjustment(payload) {
  return apiRequest("/admin/inventory/stock-adjustments/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function getInventoryAdjustments() {
  return apiRequest("/admin/inventory/stock-adjustments");
}

export async function saveInventoryAdjustment(payload) {
  return apiRequest("/admin/inventory/stock-adjustments", { method: "POST", body: JSON.stringify(payload) });
}

export async function getInventoryAdjustment(id) {
  return apiRequest(`/admin/inventory/stock-adjustments/${id}`);
}

export async function submitInventoryAdjustment(id) {
  return apiRequest(`/admin/inventory/stock-adjustments/${id}/submit`, { method: "POST", body: JSON.stringify({}) });
}

export async function approveInventoryAdjustment(id) {
  return apiRequest(`/admin/inventory/stock-adjustments/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function rejectInventoryAdjustment(id, reason = "") {
  return apiRequest(`/admin/inventory/stock-adjustments/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function reverseInventoryAdjustment(id, reason = "") {
  return apiRequest(`/admin/inventory/stock-adjustments/${id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function downloadInventoryAdjustmentReport() {
  return downloadRegisterFile("/admin/inventory/stock-adjustments/report", "inventory-adjustments.xlsx");
}

export async function getBtcResolutionCases() {
  return apiRequest("/admin/inventory/btc/resolution");
}

export async function allocateBtcResolutionCase(id, allocations) {
  return apiRequest(`/admin/inventory/btc/resolution/${id}/allocations`, { method: "POST", body: JSON.stringify({ allocations }) });
}

export async function matchBtcResolutionSales(id) {
  return apiRequest(`/admin/inventory/btc/resolution/${id}/match-sales`, { method: "POST", body: JSON.stringify({}) });
}

export async function confirmBtcResolutionPosting(id, evidence) {
  return apiRequest(`/admin/inventory/btc/resolution/${id}/confirm-posting`, { method: "POST", body: JSON.stringify(evidence || {}) });
}

export async function resolveBtcResolutionCase(id) {
  return apiRequest(`/admin/inventory/btc/resolution/${id}/resolve`, { method: "POST", body: JSON.stringify({}) });
}

export async function rejectBtcResolutionCase(id, reason = "") {
  return apiRequest(`/admin/inventory/btc/resolution/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function downloadBtcResolutionReport() {
  return downloadRegisterFile("/admin/inventory/btc/resolution/report", "btc-resolution.xlsx");
}

export async function previewMovementSheetSync(payload) {
  return apiRequest("/admin/inventory/sheets/movements/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function stageMovementSheetSync(payload) {
  return apiRequest("/admin/inventory/sheets/movements/stage", { method: "POST", body: JSON.stringify(payload) });
}

export async function getOrderLifecycleMatrix() {
  return apiRequest("/admin/inventory/lifecycle");
}

export async function getSheetFoundation() {
  return apiRequest("/admin/inventory/sheets");
}

export async function saveSheetFoundationConfig(payload) {
  return apiRequest("/admin/inventory/sheets/config", { method: "POST", body: JSON.stringify(payload) });
}

export async function seedFakeSheet(payload) {
  return apiRequest("/admin/inventory/sheets/fake-seed", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewFakeSheetSync(payload) {
  return apiRequest("/admin/inventory/sheets/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function stageFakeSheetCounts(payload) {
  return apiRequest("/admin/inventory/sheets/stage-counts", { method: "POST", body: JSON.stringify(payload) });
}

export async function testSheetConnection() {
  return apiRequest("/admin/inventory/sheets/test-connection", { method: "POST", body: JSON.stringify({}) });
}

export async function initializeSheetWorksheets(payload) {
  return apiRequest("/admin/inventory/sheets/initialize", { method: "POST", body: JSON.stringify(payload) });
}

export async function populateSheetInventory(payload) {
  return apiRequest("/admin/inventory/sheets/populate", { method: "POST", body: JSON.stringify(payload) });
}

export async function getStaffCorrectionReview() {
  return apiRequest("/admin/inventory/sheets/staff-corrections");
}

export async function previewStaffCorrectionReview(payload) {
  return apiRequest("/admin/inventory/sheets/staff-corrections/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function getBusyCorrectionReview() {
  return apiRequest("/admin/inventory/busy-corrections");
}

export async function previewBusyCorrectionWorkbook(file) {
  return file
    ? inventoryUpload("/admin/inventory/busy-corrections/preview", file)
    : apiRequest("/admin/inventory/busy-corrections/preview", { method: "POST", body: JSON.stringify({}) });
}

export async function stageBusyCorrectionWorkbook(file) {
  return file
    ? inventoryUpload("/admin/inventory/busy-corrections/stage", file)
    : apiRequest("/admin/inventory/busy-corrections/stage", { method: "POST", body: JSON.stringify({}) });
}

export async function approveBusyCorrections(payload) {
  return apiRequest("/admin/inventory/busy-corrections/approve", { method: "POST", body: JSON.stringify(payload) });
}

export async function bulkApproveBusyCorrections() {
  return apiRequest("/admin/inventory/busy-corrections/bulk-approve", { method: "POST", body: JSON.stringify({}) });
}

export async function rejectBusyCorrections(payload) {
  return apiRequest("/admin/inventory/busy-corrections/reject", { method: "POST", body: JSON.stringify(payload) });
}

export async function getBusyCorrectionHistory() {
  return apiRequest("/admin/inventory/busy-corrections/history");
}

export async function downloadBusyCorrectionReport() {
  return downloadRegisterFile("/admin/inventory/busy-corrections/report", "busy-correction-review.xlsx");
}

export async function previewVerifiedBusySnapshot(file, fields) {
  return inventoryUpload("/admin/inventory/busy-verified-snapshots/preview", file, fields);
}

export async function stageVerifiedBusySnapshot(file, fields) {
  return inventoryUpload("/admin/inventory/busy-verified-snapshots/stage", file, fields);
}

export async function getVerifiedBusySnapshotHistory() {
  return apiRequest("/admin/inventory/busy-verified-snapshots/history");
}

export async function getVerifiedBusySnapshot(id) {
  return apiRequest(`/admin/inventory/busy-verified-snapshots/${id}`);
}

export async function approveVerifiedBusySnapshot(id) {
  return apiRequest(`/admin/inventory/busy-verified-snapshots/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function downloadVerifiedBusySnapshotReport(id) {
  const path = id
    ? `/admin/inventory/busy-verified-snapshots/${id}/report`
    : "/admin/inventory/busy-verified-snapshots/report";
  return downloadRegisterFile(path, "busy-verified-snapshot.xlsx");
}

export async function inspectBusyTransactions(file) {
  return inventoryUpload("/admin/inventory/busy-transactions/inspect", file);
}

export async function previewBusyTransactions(file, fields) {
  return inventoryUpload("/admin/inventory/busy-transactions/preview", file, fields);
}

export async function stageBusyTransactions(file, fields) {
  return inventoryUpload("/admin/inventory/busy-transactions/stage", file, fields);
}

export async function getBusyTransactionHistory(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/busy-transactions/history", filters));
}

export async function getBusyTransactionBatch(id) {
  return apiRequest(`/admin/inventory/busy-transactions/${id}`);
}

export async function approveBusyTransactionBatch(id) {
  return apiRequest(`/admin/inventory/busy-transactions/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function simulateBusyTransactionPosting(id) {
  return apiRequest(`/admin/inventory/busy-transactions/${id}/simulate`, { method: "POST", body: JSON.stringify({}) });
}

export async function reverseBusyTransactionBatch(id, reason) {
  return apiRequest(`/admin/inventory/busy-transactions/${id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function downloadBusyTransactionReport(id, exceptions = false) {
  const path = id
    ? `/admin/inventory/busy-transactions/${id}/report${exceptions ? "?exceptions=1" : ""}`
    : `/admin/inventory/busy-transactions/report${exceptions ? "?exceptions=1" : ""}`;
  return downloadRegisterFile(path, exceptions ? "busy-transaction-exceptions.xlsx" : "busy-transactions.xlsx");
}

export async function getBusyApiIntegrationStatus() {
  return apiRequest("/admin/inventory/busy-api/status");
}

export async function previewAuthorizedSheetSync(payload) {
  return apiRequest("/admin/inventory/sheets/preview-sync", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewSheetPhysicalCounts(payload) {
  return apiRequest("/admin/inventory/sheets/counts/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function stageSheetPhysicalCounts(payload) {
  return apiRequest("/admin/inventory/sheets/counts/stage", { method: "POST", body: JSON.stringify(payload) });
}

export async function downloadSheetCountCorrection(payload) {
  const response = await fetch(`${API_BASE_URL}/admin/inventory/sheets/counts/correction`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getAdminToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || "Unable to download sheet count correction report");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "sheet-count-correction.xlsx";
  link.click();
  URL.revokeObjectURL(url);
}

export async function getCountReconciliation() {
  return apiRequest("/admin/inventory/counts/reconciliation");
}

export async function getCountWorkflowSummary() {
  return apiRequest("/admin/inventory/counts/workflow-summary");
}

export async function prepareCountBtcCases() {
  return apiRequest("/admin/inventory/counts/reconciliation/btc-prepare", { method: "POST", body: JSON.stringify({}) });
}

export async function getPreparedBtcCases() {
  return apiRequest("/admin/inventory/btc/prepared");
}

export async function allocatePreparedCountBtcCase(id, allocations) {
  return apiRequest(`/admin/inventory/btc/prepared/${id}/allocations`, {
    method: "POST",
    body: JSON.stringify({ allocations }),
  });
}

export async function getMovementHistory(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/movements", filters));
}

export async function downloadMovementHistory(filters = {}) {
  return downloadRegisterFile(withQuery("/admin/inventory/movements/export", filters), "inventory-movement-history.xlsx");
}

export async function getInventoryGates() {
  return apiRequest("/admin/inventory/gates");
}

export async function prepareBusyAdjustments() {
  return apiRequest("/admin/inventory/adjustments/prepare", { method: "POST", body: JSON.stringify({}) });
}

export async function getBusyAdjustments(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/adjustments", filters));
}

export async function getBusyAdjustment(id) {
  return apiRequest(`/admin/inventory/adjustments/${id}`);
}

export async function submitBusyAdjustment(id) {
  return apiRequest(`/admin/inventory/adjustments/${id}/submit`, { method: "POST", body: JSON.stringify({}) });
}

export async function approveBusyAdjustment(id) {
  return apiRequest(`/admin/inventory/adjustments/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
}

export async function rejectBusyAdjustment(id, reason = "") {
  return apiRequest(`/admin/inventory/adjustments/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
}

export async function confirmBusyAdjustmentPosting(id, evidence) {
  return apiRequest(`/admin/inventory/adjustments/${id}/confirm-posting`, { method: "POST", body: JSON.stringify(evidence) });
}

export async function verifyBusyAdjustmentPosting(id, payload) {
  return apiRequest(`/admin/inventory/adjustments/${id}/verify`, { method: "POST", body: JSON.stringify(payload) });
}

export async function downloadBusyAdjustmentProposal() {
  return downloadRegisterFile("/admin/inventory/adjustments/export", "busy-adjustment-proposal.xlsx");
}

export async function getWebsiteSyncFoundation() {
  return apiRequest("/admin/inventory/website-sync");
}

export async function updateWebsiteSyncPolicy(payload) {
  return apiRequest("/admin/inventory/website-sync/policy", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewWebsiteStockSync(payload = {}) {
  return apiRequest("/admin/inventory/website-sync/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function applyWebsiteStockSync(id, payload = {}) {
  return apiRequest(`/admin/inventory/website-sync/${id}/apply`, { method: "POST", body: JSON.stringify(payload) });
}

export async function downloadWebsiteSyncCorrection(id) {
  return downloadRegisterFile(`/admin/inventory/website-sync/${id}/export`, "website-sync-correction.xlsx");
}

export async function getInventoryReports(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/reports", filters));
}

export async function downloadInventoryReport(filters = {}) {
  return downloadRegisterFile(withQuery("/admin/inventory/reports/export", filters), `${filters.report || "inventory-report"}.xlsx`);
}

export async function inspectBusyStockWorkbook(file) {
  return inventoryUpload("/admin/inventory/busy-stock/inspect", file);
}

export async function previewBusyStockWorkbook(file, fields) {
  return inventoryUpload("/admin/inventory/busy-stock/preview", file, fields);
}

export async function confirmBusyStockWorkbook(file, payload) {
  return inventoryUpload("/admin/inventory/busy-stock/confirm", file, payload);
}

export async function inspectGodownWorkbook(file) {
  return inventoryUpload("/admin/inventory/godown/inspect", file);
}

export async function previewGodownWorkbook(file, fields) {
  return inventoryUpload("/admin/inventory/godown/preview", file, fields);
}

export async function reviewGodownWorkbook(payload) {
  return apiRequest("/admin/inventory/godown/review", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function confirmGodownWorkbook() {
  return apiRequest("/admin/inventory/godown/confirm", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function getBusyMappingProfiles() {
  return apiRequest("/admin/inventory/busy-stock/mapping-profiles");
}

export async function saveBusyMappingProfile(payload) {
  return apiRequest("/admin/inventory/busy-stock/mapping-profiles", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getBusyItemMaps() {
  return apiRequest("/admin/inventory/busy-stock/item-maps");
}

export async function saveBusyItemMap(payload) {
  return apiRequest("/admin/inventory/busy-stock/item-maps", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getBusyStockImportHistory() {
  return apiRequest("/admin/inventory/busy-stock/history");
}

export async function getBusyStockImportDetail(id) {
  return apiRequest(`/admin/inventory/busy-stock/history/${id}`);
}

async function downloadInventoryWorkbook(path, fileName, { method = "GET", file, fields } = {}) {
  const token = getAdminToken();
  const options = {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  };
  if (file) {
    const formData = new FormData();
    formData.append("file", file);
    Object.entries(fields || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null) formData.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    });
    options.body = formData;
  }
  const response = await fetch(`${API_BASE_URL}${path}`, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || "Unable to download correction workbook");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadBusyStockCorrection(file, fields = {}) {
  if (file) {
    return downloadInventoryWorkbook("/admin/inventory/busy-stock/correction", "busy-stock-correction.xlsx", {
      method: "POST",
      file,
      fields,
    });
  }
  return downloadInventoryWorkbook(
    `/admin/inventory/busy-stock/correction?previewToken=${encodeURIComponent(fields.previewToken || "")}`,
    "busy-stock-correction.xlsx"
  );
}

export async function getPhysicalCountCatalog(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/counts/catalog", filters));
}

export async function getPhysicalCountSessions(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/counts/sessions", filters));
}

export async function getPhysicalCountSession(id) {
  return apiRequest(`/admin/inventory/counts/sessions/${id}`);
}

export async function savePhysicalCountDraft(payload) {
  return apiRequest("/admin/inventory/counts/sessions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function submitPhysicalCountSession(id) {
  return apiRequest(`/admin/inventory/counts/sessions/${id}/submit`, { method: "POST", body: JSON.stringify({}) });
}

export async function approvePhysicalCountSession(id, payload = {}) {
  return apiRequest(`/admin/inventory/counts/sessions/${id}/approve`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function reviewPhysicalCountSession(id) {
  return apiRequest(`/admin/inventory/counts/sessions/${id}/review`, { method: "POST", body: JSON.stringify({}) });
}

export async function rejectPhysicalCountSession(id, reason = "", lineIds = []) {
  return apiRequest(`/admin/inventory/counts/sessions/${id}/reject`, {
    method: "POST",
    body: JSON.stringify({ reason, lineIds }),
  });
}

export async function inspectPhysicalCountWorkbook(file) {
  return inventoryUpload("/admin/inventory/counts/inspect", file);
}

export async function previewPhysicalCountWorkbook(file, fields) {
  return inventoryUpload("/admin/inventory/counts/preview", file, fields);
}

export async function confirmPhysicalCountWorkbook(file, payload) {
  return inventoryUpload("/admin/inventory/counts/confirm", file, payload);
}

export async function reviewPhysicalVariantReconciliation(payload) {
  return apiRequest("/admin/inventory/counts/variant-reconciliation", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

async function downloadCountFile(path, fileName) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${getAdminToken()}` },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || "Unable to download count workbook");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadPhysicalCountCorrection(previewToken) {
  return downloadCountFile(`/admin/inventory/counts/correction?previewToken=${encodeURIComponent(previewToken)}`, "physical-count-correction.xlsx");
}

export async function downloadPhysicalCountExport(kind) {
  return downloadCountFile(`/admin/inventory/counts/export?kind=${encodeURIComponent(kind)}`, `${kind}.xlsx`);
}

export async function downloadInventoryReconciliationExport(filters = {}) {
  const response = await fetch(`${API_BASE_URL}${withQuery("/admin/inventory/reconciliation/export", filters)}`, {
    headers: { Authorization: `Bearer ${getAdminToken()}` },
  });
  if (!response.ok) throw new Error("Unable to export inventory reconciliation");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "inventory-reconciliation.xlsx";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function getProductStockDetail(id) {
  return apiRequest(`/admin/inventory/products/${id}/stock`);
}

export async function updateProductStock(id, stock) {
  return apiRequest(`/admin/inventory/products/${id}/stock`, {
    method: "PUT",
    body: JSON.stringify(stock),
  });
}

export async function getMissingProductUnitConfigs(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/unit-config/missing", filters));
}

export async function getProductUnitSummaries(ids = []) {
  return apiRequest(withQuery("/admin/inventory/unit-config/summary", { ids: ids.join(",") }));
}

export async function confirmProductUnitConfigsBulk(payload) {
  return apiRequest("/admin/inventory/unit-config/bulk", { method: "POST", body: JSON.stringify(payload) });
}

export async function confirmProductUnitConfig(id, payload) {
  return apiRequest(`/admin/inventory/products/${id}/unit-config`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getOperationalCatalog(catalog, filters = {}) {
  return apiRequest(withQuery(`/admin/catalogs/${catalog}`, filters));
}

export async function saveOperationalProduct(catalog, product) {
  return apiRequest(`/admin/catalogs/${catalog}/products`, {
    method: "POST",
    body: JSON.stringify(product),
  });
}

export async function saveOperationalStock(catalog, stock) {
  return apiRequest(`/admin/catalogs/${catalog}/stock`, {
    method: "POST",
    body: JSON.stringify(stock),
  });
}

export async function submitOperationalMovement(catalog, movement) {
  return apiRequest(`/admin/catalogs/${catalog}/movements`, {
    method: "POST",
    body: JSON.stringify(movement),
  });
}

export async function approveOperationalMovement(catalog, id, status) {
  return apiRequest(`/admin/catalogs/${catalog}/movements/${id}/approval`, {
    method: "PUT",
    body: JSON.stringify({ status }),
  });
}

export async function importStoreProducts(products, { dryRun = false, previewToken = "" } = {}) {
  return apiRequest("/admin/catalogs/store/import", {
    method: "POST",
    body: JSON.stringify({ products, dryRun, previewToken }),
  });
}

export async function getAdminTasks() {
  return apiRequest("/admin/tasks");
}

export async function createAdminTask(task) {
  return apiRequest("/admin/tasks", { method: "POST", body: JSON.stringify(task) });
}

export async function updateTaskAssignment(id, assignment) {
  return apiRequest(`/admin/tasks/assignments/${id}`, { method: "PUT", body: JSON.stringify(assignment) });
}

export async function getHrSummary() {
  return apiRequest("/admin/hr");
}

export async function saveHrAttendance(attendance) {
  return apiRequest("/admin/hr/attendance", {
    method: "POST",
    body: JSON.stringify(attendance),
  });
}

export async function getNewsletterSubscribers(filters = {}) {
  return apiRequest(withQuery("/admin/newsletter", filters));
}

export async function updateNewsletterSubscriber(id, status) {
  return apiRequest(`/admin/newsletter/${id}`, { method: "PUT", body: JSON.stringify({ status }) });
}

export async function getAdminReturns() {
  return apiRequest("/admin/returns");
}

export async function listReturnOperations() {
  return apiRequest("/admin/returns/operations");
}

export async function approveAdminReturn(id, payload = {}) {
  return apiRequest(`/admin/returns/${id}/approve`, { method: "POST", body: JSON.stringify({ confirm: true, ...payload }) });
}

export async function recordReturnReceipt(id, payload = {}) {
  return apiRequest(`/admin/returns/${id}/receipt`, { method: "POST", body: JSON.stringify(payload) });
}

export async function saveReturnInspection(id, payload = {}) {
  return apiRequest(`/admin/returns/inspections/${id}`, { method: "POST", body: JSON.stringify(payload) });
}

export async function restoreReturnStock(id, payload = {}) {
  return apiRequest(`/admin/returns/inspections/${id}/restore`, { method: "POST", body: JSON.stringify(payload) });
}

export async function refundReturnInspection(id, payload = {}) {
  return apiRequest(`/admin/returns/inspections/${id}/refund`, { method: "POST", body: JSON.stringify(payload) });
}

export async function reconcileReturnRefund(id) {
  return apiRequest(`/admin/returns/refunds/${id}/reconcile`, { method: "POST", body: JSON.stringify({}) });
}

export async function recordReturnCodPayout(id, payload = {}) {
  return apiRequest(`/admin/returns/refunds/${id}/cod-payout`, { method: "POST", body: JSON.stringify({ confirm: true, ...payload }) });
}

export async function reconcileDelhiveryRto(id) {
  return apiRequest(`/admin/delhivery/shipments/${id}/rto/reconcile`, { method: "POST", body: JSON.stringify({}) });
}

export async function recordRtoPhysicalReceipt(id, payload = {}) {
  return apiRequest(`/admin/delhivery/rto/${id}/receipt`, { method: "POST", body: JSON.stringify({ confirm: true, physicalReceived: true, ...payload }) });
}

export async function updateAdminReturn(id, payload) {
  return apiRequest(`/admin/returns/${id}`, { method: "PUT", body: JSON.stringify(payload) });
}

export async function updateAdminShipment(id, payload) {
  return apiRequest(`/admin/orders/${id}/shipment`, { method: "PUT", body: JSON.stringify(payload) });
}

export async function savePorterBooking(id, payload) {
  return apiRequest(`/admin/orders/${id}/porter-booking`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function markOrderCodCollected(id, remarks = "") {
  return apiRequest(`/admin/orders/${id}/cod-collected`, {
    method: "PUT",
    body: JSON.stringify({ remarks }),
  });
}

export async function updateAdminBlogPost(id, post) {
  return apiRequest(`/admin/blog/${id}`, { method: "PUT", body: JSON.stringify(post) });
}

export async function getSalesmen() {
  return apiRequest("/admin/salesmen");
}

export async function getSalesLeads(filters = {}) {
  return apiRequest(withQuery("/admin/leads", filters));
}

export async function getSalesLead(id) {
  return apiRequest(`/admin/leads/${id}`);
}

export async function createSalesLead(payload) {
  return apiRequest("/admin/leads", { method: "POST", body: JSON.stringify(payload) });
}

export async function updateSalesLead(id, payload) {
  return apiRequest(`/admin/leads/${id}`, { method: "PUT", body: JSON.stringify(payload) });
}

export async function downloadSalesLeads(filters = {}) {
  const response = await fetch(`${API_BASE_URL}${withQuery("/admin/leads/export", filters)}`, {
    headers: { Authorization: `Bearer ${getAdminToken()}` },
  });
  if (!response.ok) throw new Error("Unable to export leads");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "golden-creation-leads.xlsx";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function searchSalesCatalogProducts(filters = {}) {
  const normalized = { ...filters };
  ["categoryIds", "brandIds", "tagIds", "collectionIds"].forEach((key) => {
    if (Array.isArray(normalized[key])) normalized[key] = normalized[key].join(",");
  });
  return apiRequest(withQuery("/admin/sales-catalog-products", normalized));
}

export async function getSalesCatalogs(filters = {}) {
  return apiRequest(withQuery("/admin/sales-catalogs", filters));
}

export async function getSalesCatalog(id) {
  return apiRequest(`/admin/sales-catalogs/${id}`);
}

export async function createSalesCatalog(payload) {
  return apiRequest("/admin/sales-catalogs", { method: "POST", body: JSON.stringify(payload) });
}

export async function updateSalesCatalog(id, payload) {
  return apiRequest(`/admin/sales-catalogs/${id}`, { method: "PUT", body: JSON.stringify(payload) });
}

export async function duplicateSalesCatalog(id) {
  return apiRequest(`/admin/sales-catalogs/${id}/duplicate`, { method: "POST" });
}

export async function generateSalesCatalog(id) {
  return apiRequest(`/admin/sales-catalogs/${id}/generate`, { method: "POST" });
}

export async function archiveSalesCatalog(id) {
  return apiRequest(`/admin/sales-catalogs/${id}/archive`, { method: "POST" });
}

export async function deleteSalesCatalog(id) {
  return apiRequest(`/admin/sales-catalogs/${id}`, { method: "DELETE" });
}

export async function recordSalesCatalogShare(id, payload) {
  return apiRequest(`/admin/sales-catalogs/${id}/share`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function downloadSalesCatalog(id, name = "catalog") {
  const response = await fetch(`${API_BASE_URL}/admin/sales-catalogs/${id}/download`, {
    headers: { Authorization: `Bearer ${getAdminToken()}` },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || "Unable to download catalog");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${String(name || "catalog").replace(/[^a-z0-9]+/gi, "-")}.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function runBulkAction(entity, action, ids) {
  return apiRequest(`/admin/bulk/${entity}`, { method: "POST", body: JSON.stringify({ action, ids }) });
}

export async function getRemovalRequests(filters = {}) {
  return apiRequest(withQuery("/admin/removal-requests", filters));
}

export async function decideRemovalRequest(id, payload) {
  return apiRequest(`/admin/removal-requests/${id}/decision`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function downloadAdminXlsx(type, filters = {}) {
  const response = await fetch(`${API_BASE_URL}${withQuery(`/admin/exports/${type}`, filters)}`, {
    headers: { Authorization: `Bearer ${getAdminToken()}` },
  });
  if (!response.ok) throw new Error("Unable to export workbook");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${type}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function getSeoSettings() {
  return apiRequest("/admin/seo/settings");
}

export async function updateSeoSettings(settings) {
  return apiRequest("/admin/seo/settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export async function getSeoScripts() {
  return apiRequest("/admin/seo/scripts");
}

export async function saveSeoScript(script) {
  return apiRequest(script?.id ? `/admin/seo/scripts/${script.id}` : "/admin/seo/scripts", {
    method: script?.id ? "PUT" : "POST",
    body: JSON.stringify(script),
  });
}

export async function deleteSeoScript(id) {
  return apiRequest(`/admin/seo/scripts/${id}`, {
    method: "DELETE",
  });
}

export async function getProductSeo(id) {
  return apiRequest(`/admin/seo/products/${id}`);
}

export async function updateProductSeo(id, payload) {
  return apiRequest(`/admin/seo/products/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getBlogSeo(id) {
  return apiRequest(`/admin/seo/blogs/${id}`);
}

export async function updateBlogSeo(id, payload) {
  return apiRequest(`/admin/seo/blogs/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getMediaSeo(id) {
  return apiRequest(`/admin/seo/media/${id}`);
}

export async function updateMediaSeo(id, payload) {
  return apiRequest(`/admin/seo/media/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getSeoAudit() {
  return apiRequest("/admin/seo/audit");
}

export async function getSeoFeedStatus() {
  return apiRequest("/admin/seo/feed-status");
}

export async function listPackagingMaster() {
  return apiRequest("/admin/packaging");
}

export async function getPackagingMaster(id) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}`);
}

export async function savePackagingMaster(payload) {
  return apiRequest("/admin/packaging", { method: "POST", body: JSON.stringify(payload) });
}

export async function removePackagingMaster(id) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function submitPackagingMeasurements(id, payload) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/measurements`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function verifyPackagingMeasurements(id, payload) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/verify`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function unverifyPackagingMeasurements(id, payload) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/unverify`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function activatePackagingMaster(id, payload) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/activate`, {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

export async function deactivatePackagingMaster(id, payload) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/deactivate`, {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

export async function listPackagingEligibility(id) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/eligibility`);
}

export async function upsertPackagingEligibility(id, payload) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/eligibility`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function deactivatePackagingEligibility(eligibilityId) {
  return apiRequest(`/admin/packaging/eligibility/${encodeURIComponent(eligibilityId)}`, {
    method: "DELETE",
  });
}

export async function listPackagingMeasurementHistory(id) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/history`);
}

export async function listPackagingAuditLog(id) {
  return apiRequest(`/admin/packaging/${encodeURIComponent(id)}/audit`);
}

export async function getPackagingReadinessReport() {
  return apiRequest("/admin/packaging/reports/readiness");
}

export async function exportPackagingMeasurementWorkbook() {
  return apiRequest("/admin/packaging/reports/measurements/export");
}

export async function importPackagingMeasurementWorkbook(payload) {
  return apiRequest("/admin/packaging/reports/measurements/import", {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

export async function bulkAssignPackagingEligibility(payload) {
  return apiRequest("/admin/packaging/eligibility/bulk", {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

export async function getManualEntryCatalog(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/manual-entry/catalog", filters));
}

export async function getManualEntryDraft(section) {
  return apiRequest(withQuery("/admin/inventory/manual-entry/draft", { section }));
}

export async function saveManualEntryDraft(payload) {
  return apiRequest("/admin/inventory/manual-entry/draft", { method: "POST", body: JSON.stringify(payload) });
}

export async function previewManualEntry(payload) {
  return apiRequest("/admin/inventory/manual-entry/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function submitManualEntry(payload) {
  return apiRequest("/admin/inventory/manual-entry/submit", { method: "POST", body: JSON.stringify(payload) });
}

export async function getPostingWorkflowGates() {
  return apiRequest("/admin/inventory/posting/workflow/gates");
}

export async function previewPostingWorkflow(payload) {
  return apiRequest("/admin/inventory/posting/workflow/preview", { method: "POST", body: JSON.stringify(payload) });
}

export async function submitPostingWorkflow(payload) {
  return apiRequest("/admin/inventory/posting/workflow/submit", { method: "POST", body: JSON.stringify(payload) });
}

export async function approvePostingWorkflow(payload) {
  return apiRequest("/admin/inventory/posting/workflow/approve", { method: "POST", body: JSON.stringify(payload) });
}

export async function rejectPostingWorkflow(payload) {
  return apiRequest("/admin/inventory/posting/workflow/reject", { method: "POST", body: JSON.stringify(payload) });
}

export async function reversePostingWorkflow(payload) {
  return apiRequest("/admin/inventory/posting/workflow/reverse", { method: "POST", body: JSON.stringify(payload) });
}

export async function getPostingHistory(filters = {}) {
  return apiRequest(withQuery("/admin/inventory/posting/workflow/history", filters));
}

export async function getPostedWorkflow(ref) {
  return apiRequest(`/admin/inventory/posting/workflow/${encodeURIComponent(ref)}`);
}
