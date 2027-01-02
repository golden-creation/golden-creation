import express from "express";
import { listFreePenRegistrations } from "../controllers/free-pen.controller.js";
import jwt from "jsonwebtoken";
import { configuredJwtSecret } from "../config/runtime-safety.js";
import db from "../config/db.js";
import { attachAdminAudit } from "../middleware/admin-audit.middleware.js";
import { adminSessionRevoked } from "../services/admin-session.js";
import {
  exportAuditEvents,
  listAuditEvents,
  recordAuditObservations,
  rejectAuditMutation,
  requireAuditSuperAdmin,
} from "../controllers/admin-audit.controller.js";

import {
  changeAdminPassword,
  getAdminDashboard,
  getAdminGodowns,
  getAdminOrders,
  getAdminProfile,
  getAdminStaff,
  loginAdmin,
  logoutAdmin,
  requestAdminPasswordReset,
  requestAdminSecurityOtp,
  resetAdminApiAccess,
  terminateAdminSessions,
  updateAdminProfile,
  updateAdminTwoFactor,
  uploadAdminProfileImage,
  verifyAdminLoginOtp,
  verifyAdminPasswordReset,
} from "../controllers/admin.controller.js";
import {
  getAdminBulkOrderPrint,
  getAdminBulkOrderPrintPdf,
  getAdminOrderPrint,
  getAdminOrderPrintPdf,
} from "../controllers/order-print.controller.js";
import {
  approveOperationalMovement,
  bulkAction,
  createOperationalMovement,
  createReturnRequest,
  createTask,
  deleteAdminBlogPostPersistent,
  exportAdminXlsx,
  getAdminBlogPosts,
  getAdminReturns,
  getCatalogInventory,
  getHrSummary,
  getLookups,
  getNewsletterSubscribers,
  getOperationalCatalog,
  confirmProductUnitConfig,
  confirmProductUnitConfigsBulk,
  getMissingProductUnitConfigs,
  getProductUnitSummaries,
  getProductStockDetail,
  getTasks,
  importStoreProducts,
  refreshAdminLowStock,
  saveHrAttendance,
  saveAdminBlogPost,
  saveOperationalStock,
  saveStoreProduct,
  saveWarehouseProduct,
  updateNewsletterSubscriber,
  updateProductStock,
  updateReturnRequest,
  updateShipment,
  updateTaskAssignment,
} from "../controllers/expansion.controller.js";
import {
  busyStockUploadMiddleware,
  confirmBusyStockWorkbook,
  downloadBusyStockCorrection,
  exportInventoryReconciliation,
  getBusyItemMaps,
  getBusyMappingProfiles,
  getBusyStockImportDetail,
  getBusyStockImportHistory,
  getInventoryReconciliation,
  inspectBusyStockWorkbook,
  previewBusyStockWorkbook,
  saveBusyItemMap,
  saveBusyMappingProfile,
} from "../controllers/inventory-reconciliation.controller.js";
import {
  approvePhysicalCountSession,
  confirmPhysicalCountWorkbook,
  countUploadMiddleware,
  downloadPhysicalCountCorrection,
  exportPhysicalCounts,
  getCountCatalog,
  getPhysicalCountSession,
  getPhysicalCountSessions,
  inspectPhysicalCountWorkbook,
  previewPhysicalCountWorkbook,
  rejectPhysicalCountSession,
  reviewPhysicalCountSession,
  reviewPhysicalVariantReconciliation,
  previewSheetPhysicalCounts,
  stageSheetPhysicalCounts,
  downloadSheetCountCorrection,
  getCountReconciliation,
  getCountWorkflowSummary,
  prepareCountBtcCases,
  getPreparedBtcCases,
  allocatePreparedCountBtcCase,
  savePhysicalCountDraft,
  submitPhysicalCountSession,
} from "../controllers/physical-count.controller.js";
import {
  confirmBusyRegisterWorkbookRequest,
  downloadBusyRegisterCorrection,
  exportBusyRegisterHistory,
  getBusyRegisterHistory,
  inspectBusyRegisterWorkbookRequest,
  previewBusyRegisterWorkbookRequest,
} from "../controllers/busy-register.controller.js";
import {
  approveBtcReconciliationCase,
  confirmBtcReconciliationPosting,
  exportBtcReconciliationCases,
  getBtcReconciliationCase,
  getBtcReconciliationCases,
  openBtcReconciliationCases,
  rejectBtcReconciliationCase,
  resolveBtcReconciliationCase,
  saveBtcReconciliationAllocations,
} from "../controllers/btc-reconciliation.controller.js";
import {
  approveTransferRequest,
  cancelTransferRequest,
  completeTransferRequest,
  exportMovementHistory,
  exportTransferWorkbook,
  getMovementHistory,
  getOrderLifecycleMatrix,
  getSheetFoundation,
  getTransfer,
  getTransferCatalog,
  getTransfers,
  getTransferSlip,
  initializeSheetWorksheets,
  populateSheetInventory,
  getStaffCorrectionReview,
  previewStaffCorrectionReview,
  previewAuthorizedSheets,
  previewFakeSheetSync,
  rejectTransferRequest,
  runIsolatedLifecycleEvent,
  saveSheetFoundationConfig,
  saveTransfer,
  seedFakeSheet,
  stageFakeSheetCounts,
  testSheetConnection,
  submitTransferRequest,
  updateManualOrderStockPolicy,
} from "../controllers/inventory-hij.controller.js";
import {
  approveBusyCorrectionRequest,
  approveVerifiedBusySnapshotRequest,
  bulkApproveBusyCorrectionRequest,
  downloadBusyCorrectionReport,
  downloadVerifiedBusySnapshotReport,
  getBusyCorrectionHistory,
  getBusyCorrectionReview,
  getVerifiedBusySnapshot,
  getVerifiedBusySnapshotHistory,
  previewBusyCorrectionReviewRequest,
  previewVerifiedBusySnapshotRequest,
  rejectBusyCorrectionRequest,
  stageBusyCorrectionReviewRequest,
  stageVerifiedBusySnapshotRequest,
} from "../controllers/busy-verified-snapshot.controller.js";
import {
  approveBusyTransactionBatchRequest,
  downloadBusyTransactionReport,
  getBusyApiIntegrationStatus,
  getBusyTransactionBatch,
  getBusyTransactionHistory,
  inspectBusyTransactionsRequest,
  previewBusyTransactionsRequest,
  reverseBusyTransactionBatchRequest,
  simulateBusyTransactionPostingRequest,
  stageBusyTransactionsRequest,
} from "../controllers/inventory-transaction.controller.js";
import {
  allocateBtcResolutionRequest,
  approveInventoryAdjustmentRequest,
  approveStockTransferRequest,
  cancelStockTransferRequest,
  confirmBtcResolutionRequest,
  dispatchStockTransferRequest,
  downloadBtcResolutionReport,
  downloadInventoryAdjustmentReport,
  downloadStockTransferReport,
  getBtcResolutionCases,
  getInventoryAdjustment,
  getInventoryAdjustments,
  getMovementCatalog,
  getStockTransfer,
  getStockTransfers,
  matchBtcSalesRequest,
  previewInventoryAdjustmentRequest,
  previewMovementSheetRequest,
  previewStockTransferRequest,
  receiveStockTransferRequest,
  rejectBtcResolutionRequest,
  rejectInventoryAdjustmentRequest,
  rejectStockTransferRequest,
  resolveBtcResolutionRequest,
  reverseInventoryAdjustmentRequest,
  saveInventoryAdjustmentRequest,
  saveStockTransferRequest,
  simulateStockTransferRequest,
  stageMovementSheetRequest,
  submitInventoryAdjustmentRequest,
  submitStockTransferRequest,
} from "../controllers/inventory-movement.controller.js";
import {
  applyWebsiteStockSync,
  approveBusyAdjustment,
  confirmBusyAdjustmentPosting,
  exportBusyAdjustmentProposal,
  exportInventoryReports,
  exportWebsiteStockSync,
  getBusyAdjustment,
  getBusyAdjustments,
  getInventoryGates,
  getInventoryReports,
  getWebsiteSyncFoundation,
  prepareBusyAdjustments,
  previewWebsiteStockSync,
  rejectBusyAdjustment,
  submitBusyAdjustment,
  updateWebsiteSyncPolicy,
  verifyBusyAdjustmentPosting,
} from "../controllers/inventory-klm.controller.js";
import {
  getManualEntryCatalog,
  getManualEntryDraft,
  getManualEntryGates,
  previewManualEntryRequest,
  saveManualEntryDraftRequest,
  submitManualEntryRequest,
} from "../controllers/inventory-manual-entry.controller.js";
import {
  approvePostingWorkflowRequest,
  getInventoryLedger,
  getInventoryPostingGates,
  getPostedStock,
  getSellableStockPolicyRequest,
  getPostingWorkflowGates,
  getPostingWorkflowRecordRequest,
  listPostingHistoryRequest,
  postAdjustmentRequest,
  postBtcRequest,
  postCountsRequest,
  postTransactionsRequest,
  postTransferRequest,
  previewPostingWorkflowRequest,
  rejectPostingWorkflowRequest,
  reversePostingRequest,
  reversePostingWorkflowRequest,
  submitPostingWorkflowRequest,
} from "../controllers/inventory-posting.controller.js";
import {
  confirmGodownWorkbookRequest,
  downloadWarehouseCorrection,
  inspectGodownWorkbookRequest,
  previewGodownWorkbookRequest,
  reviewGodownWorkbookRequest,
} from "../controllers/godown-warehouse.controller.js";
import {
  createAdminBrand,
  deleteAdminBrand,
  getAdminBrandDetail,
  getAdminBrands,
  restoreAdminBrand,
  updateAdminBrand,
  updateAdminBrandFeatured,
  updateAdminBrandStatus,
} from "../controllers/brand.controller.js";
import {
  createAdminDiscount,
  deleteAdminDiscount,
  duplicateAdminDiscount,
  exportAdminDiscounts,
  getAdminDiscountAnalytics,
  getAdminDiscountDetail,
  getAdminDiscounts,
  updateAdminDiscount,
  updateAdminDiscountStatus,
} from "../controllers/discount.controller.js";
import {
  createAdminBundle,
  deleteAdminBundle,
  getAdminBundleDetail,
  getAdminBundles,
  updateAdminBundle,
} from "../controllers/bundle.controller.js";
import {
  getAdminCorporateEnquiries,
  getAdminCorporateEnquiryDetail,
  updateAdminCorporateEnquiry,
} from "../controllers/corporate.controller.js";
import {
  getAdminContactEnquiries,
  updateAdminContactEnquiry,
} from "../controllers/contact.controller.js";
import {
  bulkSetAvailableOnRequest,
  getAdminProductRequests,
  updateAdminProductRequest,
} from "../controllers/product-request.controller.js";
import {
  bulkDeleteAdminTags,
  createAdminCollection,
  createAdminTag,
  deleteAdminCollection,
  deleteAdminTag,
  getAdminCollectionDetail,
  getAdminCollections,
  getTags,
  previewAdminCollection,
  updateAdminCollection,
  updateAdminCollectionStatus,
  updateAdminTag,
  updateAdminTagStatus,
} from "../controllers/merchandising.controller.js";
import {
  createAdminMenu,
  deleteAdminMenu,
  duplicateAdminMenu,
  getAdminMenuBrands,
  getAdminMenus,
  getMenuReferences,
  reorderAdminMenus,
  restoreAdminMenu,
  updateAdminMenu,
  updateAdminMenuBrands,
} from "../controllers/menu.controller.js";
import {
  getAdminHomepageBestsellers,
  getAdminHomepageImage,
  getAdminHomepageImageLibrary,
  getAdminHomepageImages,
  getAdminHomepageSection,
  getAdminHomepageSections,
  updateAdminHomepageBestsellers,
  updateAdminHomepageImage,
  updateAdminHomepageSection,
  uploadAdminHomepageImage,
} from "../controllers/homepage-bestsellers.controller.js";
import {
  approveStockMovement,
  createAdminCategory,
  createAdminCustomer,
  createAdminBill,
  createAdminOrder,
  createAdminRole,
  createAdminStaff,
  createAdminSupplier,
  createAdminTaxRule,
  createShippingRule,
  createStockMovement,
  createWarehouseProduct,
  createWarehouseStock,
  deleteAdminCustomer,
  deleteAdminCategory,
  deleteAdminStaff,
  deleteAdminSupplier,
  deleteAdminTaxRule,
  deleteShippingRule,
  downloadAdminBillPdf,
  getAdminCategories,
  getAdminActivity,
  getAdminBillingData,
  getAdminCustomerDetail,
  getAdminCustomers,
  getAdminInventory,
  getAdminNotifications,
  getAdminOrderDetail,
  getAdminPayments,
  getAdminReportsData,
  getAdminRoles,
  getAdminShipping,
  getAdminStaffProfile,
  getAdminStoreSettings,
  getAdminSuppliersData,
  getAdminTaxRules,
  getAdminWarehouse,
  importAdminProducts,
  markAdminNotificationsRead,
  searchAdmin,
  updateAdminCategory,
  updateAdminOrderStatus,
  updateAdminStaff,
  updateAdminStoreSetting,
  updateAdminSupplier,
  updateAdminTaxRule,
  updateGstReturnStatus,
  updateShippingRule,
  sendAdminBill,
} from "../controllers/admin-modules.controller.js";
import {
  completeVideoUpload,
  createVideoUploadUrl,
  deleteAdminMedia,
  getRemoteMediaMigration,
  handleMediaUploadError,
  uploadAdminMedia,
  uploadMiddleware,
  runRemoteMediaMigration,
} from "../controllers/media.controller.js";
import {
  createDriveFolder,
  deleteDriveFile,
  deleteDriveFolder,
  driveUploadMiddleware,
  getDriveItems,
  updateDriveFile,
  updateDriveFolder,
  uploadDriveFile,
} from "../controllers/drive.controller.js";
import {
  archiveSalesCatalog,
  createSalesCatalog,
  createSalesLead,
  deleteSalesCatalog,
  duplicateSalesCatalog,
  downloadSalesCatalog,
  exportSalesLeads,
  generateSalesCatalog,
  getSalesCatalog,
  getSalesCatalogs,
  getSalesLead,
  getSalesLeads,
  getSalesmen,
  recordSalesCatalogShare,
  searchSalesCatalogProducts,
  updateSalesCatalog,
  updateSalesLead,
} from "../controllers/sales.controller.js";
import {
  createCommerceShippingRule,
  deletePartialCodRule,
  getCommerceShipping,
  getPaymentSettings,
  updatePackagingAllowance,
  updateShippingContribution,
  savePartialCodRule,
  updateCommerceShippingRule,
  savePorterBooking,
  updatePaymentSettings,
} from "../controllers/commerce-admin.controller.js";
import {
  getAdminBlogSeo,
  getAdminMediaSeo,
  getAdminProductSeo,
  getAdminSeoAudit,
  getAdminSeoFeedStatus,
  getAdminSeoScripts,
  getAdminSeoSettings,
  removeAdminSeoScript,
  saveAdminSeoScript,
  updateAdminBlogSeo,
  updateAdminMediaSeo,
  updateAdminProductSeo,
  updateAdminSeoSettings,
} from "../controllers/seo-admin.controller.js";
import {
  createAdminAffiliate,
  createAdminManualAdjustment,
  deleteAdminCommissionRule,
  getAdminAffiliateApplications,
  getAdminAffiliates,
  getAdminCommissionRules,
  getAdminReferralCustomers,
  getAdminReferralLedger,
  getAdminReferralReports,
  getAdminReferralSettings,
  getAdminWithdrawals,
  saveAdminCommissionRule,
  updateAdminAffiliate,
  updateAdminAffiliateApplication,
  updateAdminReferralSettings,
  updateAdminWithdrawal,
} from "../controllers/referral-affiliate.controller.js";
import { listUncertainPaymentHolds, markCodCollected, recheckUncertainPaymentHold, reconcileAdminCapturedPayments, reconcileAdminPaymentWebhooks } from "../controllers/checkout.controller.js";
import {
  decideRemovalRequest,
  getRemovalRequests,
  requireAdminDeleteApproval,
} from "../controllers/removal-requests.controller.js";

const router = express.Router();

router.use(attachAdminAudit);

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(results);
    });
  });
}

function parsePermissionValue(value) {
  const expandLegacyPermissions = (permissions) => {
    const expanded = new Set(permissions);

    if (expanded.has("products")) {
      expanded.add("categories");
      expanded.add("bundles");
      expanded.add("media");
    }
    if (expanded.has("customers")) {
      expanded.add("contact_enquiries");
      expanded.add("corporate_enquiries");
      expanded.add("newsletter");
    }
    if (expanded.has("orders")) {
      expanded.add("returns");
      expanded.add("billing");
    }
    if (expanded.has("users")) {
      expanded.add("hr");
    }
    if (expanded.has("blog") || expanded.has("brands") || expanded.has("collections") || expanded.has("menus") || expanded.has("bundles")) {
      expanded.add("media");
    }

    return [...expanded];
  };

  if (Array.isArray(value)) {
    return expandLegacyPermissions(value.map((item) => String(item).trim()).filter(Boolean));
  }

  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed)
        ? expandLegacyPermissions(parsed.map((item) => String(item).trim()).filter(Boolean))
        : [];
    } catch {
      return [];
    }
  }

  return [];
}

/* ADMIN AUTH */

async function requireAdminAuth(
  req,
  res,
  next
) {
  const header =
    req.headers.authorization || "";

  const token = header.startsWith(
    "Bearer "
  )
    ? header.slice(7)
    : null;

  if (!token) {
    return res.status(401).json({
      message:
        "Admin login required",
    });
  }

  try {
    const payload = jwt.verify(token, configuredJwtSecret(process.env, "JWT_SECRET"));

    if (payload.type !== "admin") {
      return res.status(403).json({
        message:
          "Admin access required",
      });
    }

    const rows = await dbQuery(
      `
        SELECT id, name, email, role, status, permissions
        FROM admins
        WHERE id = ?
        LIMIT 1
      `,
      [payload.id]
    );
    const admin = rows[0];

    if (!admin || String(admin.status || "").trim().toLowerCase() !== "active") {
      return res.status(403).json({
        message: "Admin account is inactive or unavailable",
      });
    }

    if (await adminSessionRevoked(token)) {
      return res.status(401).json({ message: "Invalid or expired admin session" });
    }

    req.admin = {
      ...payload,
      id: admin.id,
      name: admin.name,
      email: admin.email,
      role: admin.role,
      status: admin.status,
      permissions: parsePermissionValue(admin.permissions),
    };

    next();
  } catch (error) {
    res.status(401).json({
      message:
        "Invalid or expired admin session",
    });
  }
}

function requireSuperAdmin(
  req,
  res,
  next
) {
  if (!isPrivilegedAdminRole(req.admin)) {
    return res.status(403).json({
      message:
        "Only admin users can access the activity log",
    });
  }

  next();
}

function permissionList(admin) {
  return parsePermissionValue(admin?.permissions);
}

function requiredPermissions(path) {
  const anyProductLookup = [
    "products",
    "categories",
    "brands",
    "tags",
    "collections",
    "bundles",
    "orders",
    "billing",
    "discounts",
    "inventory",
    "warehouse",
    "store",
    "suppliers",
    "leads",
    "sales_catalogs",
    "seo_marketing",
    "referral_affiliate",
  ];
  const mediaUsers = [
    "products",
    "categories",
    "brands",
    "collections",
    "menus",
    "bundles",
    "blog",
    "profile",
    "drive",
    "media",
  ];

  if (path === "/dashboard") return ["dashboard"];
  if (path === "/search") return ["dashboard"];
  if (path.startsWith("/lookups/")) return anyProductLookup;
  if (path.startsWith("/media")) return mediaUsers;
  if (path.startsWith("/drive")) return ["drive"];

  if (path.startsWith("/exports/website-products")) return ["products"];
  if (path.startsWith("/exports/warehouse-products")) return ["warehouse"];
  if (path.startsWith("/exports/store-products")) return ["store"];
  if (path.startsWith("/exports/brands")) return ["brands"];
  if (path.startsWith("/exports/orders")) return ["orders"];
  if (path.startsWith("/exports/bills")) return ["billing"];
  if (path.startsWith("/exports/customers")) return ["customers"];
  if (path.startsWith("/exports/free-pen-registrations")) return ["customers"];
  if (path.startsWith("/free-pen-registrations")) return ["customers"];
  if (path.startsWith("/exports/suppliers")) return ["suppliers"];
  if (path.startsWith("/exports/subscribers")) return ["newsletter"];
  if (path.startsWith("/exports/blogs")) return ["blog"];

  const rules = [
    ["/orders", "orders"],
    ["/returns", "returns"],
    ["/billing", "billing"],
    ["/contact-enquiries", "contact_enquiries"],
    ["/product-requests", "contact_enquiries"],
    ["/products/available-on-request", "products"],
    ["/corporate-enquiries", "corporate_enquiries"],
    ["/staff", "users"],
    ["/roles", "roles"],
    ["/activity", "activity_log"],
    ["/customers", "customers"],
    ["/categories", "categories"],
    ["/products/import", "products"],
    ["/brands", "brands"],
    ["/tags", "tags"],
    ["/collections", "collections"],
    ["/homepage", "collections"],
    ["/menus", "menus"],
    ["/bundles", "bundles"],
    ["/inventory", "inventory"],
    ["/catalogs/warehouse", "warehouse"],
    ["/warehouse", "warehouse"],
    ["/godowns", "warehouse"],
    ["/catalogs/store", "store"],
    ["/store-settings", "store"],
    ["/tax-rules", "store"],
    ["/shipping", "shipping"],
    ["/delhivery", "shipping"],
    ["/payments", "payments"],
    ["/payment-settings", "payments"],
    ["/discounts", "discounts"],
    ["/tasks", "tasks"],
    ["/hr", "hr"],
    ["/newsletter", "newsletter"],
    ["/blog", "blog"],
    ["/suppliers", "suppliers"],
    ["/reports", "reports"],
    ["/exports", "reports"],
    ["/leads", "leads"],
    ["/salesmen", "leads"],
    ["/sales-catalogs", "sales_catalogs"],
    ["/sales-catalog-products", "sales_catalogs"],
    ["/seo", "seo_marketing"],
    ["/referrals", "referral_affiliate"],
    ["/affiliate-applications", "referral_affiliate"],
    ["/affiliates", "referral_affiliate"],
    ["/wallet/withdrawals", "referral_affiliate"],
  ];

  const match = rules.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  return match?.[1] ? [match[1]] : [];
}

function requireModulePermission(req, res, next) {
  if (isPrivilegedAdminRole(req.admin)) {
    next();
    return;
  }

  const required = requiredPermissions(req.path);
  const permissions = Array.isArray(required) ? required : required ? [required] : [];
  if (!permissions.length) {
    next();
    return;
  }

  const assignedPermissions = permissionList(req.admin);
  if (permissions.some((permission) => assignedPermissions.includes(permission))) {
    next();
    return;
  }

  res.status(403).json({ message: "You do not have permission to access this module" });
}

function isSuperAdminRole(admin) {
  return String(admin?.role || "").trim().toLowerCase() === "super admin";
}

function isPrivilegedAdminRole(admin) {
  return ["super admin", "technical developer"].includes(String(admin?.role || "").trim().toLowerCase());
}

/* LOGIN */

router.post(
  "/login",
  loginAdmin
);

router.post(
  "/login/verify-otp",
  verifyAdminLoginOtp
);

router.post(
  "/password-reset/request",
  requestAdminPasswordReset
);

router.post(
  "/password-reset/verify",
  verifyAdminPasswordReset
);

/* PROTECTED ROUTES */

router.use(requireAdminAuth);

router.use((req, res, next) => {
  if (String(req.admin?.role || "").trim().toLowerCase() !== "salesman") {
    next();
    return;
  }

  const allowedPrefixes = [
    "/dashboard",
    "/leads",
    "/sales-catalogs",
    "/sales-catalog-products",
    "/drive",
    "/tasks",
    "/profile",
    "/logout",
    "/security",
  ];
  const allowedLookups = new Set(["products", "categories", "brands", "tags", "collections"]);

  if (allowedPrefixes.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))) {
    next();
    return;
  }

  if (req.path.startsWith("/lookups/") && allowedLookups.has(req.path.split("/").pop())) {
    next();
    return;
  }

  res.status(403).json({ message: "This module is not available to Salesman accounts" });
});

router.use(requireModulePermission);

router.get("/audit/events", requireAuditSuperAdmin, listAuditEvents);
router.get("/audit/export", requireAuditSuperAdmin, exportAuditEvents);
router.post("/audit/observations", recordAuditObservations);
router.put("/audit/events", requireAuditSuperAdmin, rejectAuditMutation);
router.put("/audit/events/:id", requireAuditSuperAdmin, rejectAuditMutation);
router.patch("/audit/events", requireAuditSuperAdmin, rejectAuditMutation);
router.patch("/audit/events/:id", requireAuditSuperAdmin, rejectAuditMutation);
router.delete("/audit/events", requireAuditSuperAdmin, rejectAuditMutation);
router.delete("/audit/events/:id", requireAuditSuperAdmin, rejectAuditMutation);

router.get("/contact-enquiries", getAdminContactEnquiries);
router.patch("/contact-enquiries/:id", updateAdminContactEnquiry);
router.get("/product-requests", getAdminProductRequests);
router.patch("/product-requests/:id", updateAdminProductRequest);
router.post("/products/available-on-request", bulkSetAvailableOnRequest);

router.get("/removal-requests", requireSuperAdmin, getRemovalRequests);
router.put("/removal-requests/:id/decision", requireSuperAdmin, decideRemovalRequest);

router.get("/seo/settings", getAdminSeoSettings);
router.put("/seo/settings", requireSuperAdmin, updateAdminSeoSettings);
router.get("/seo/scripts", getAdminSeoScripts);
router.post("/seo/scripts", requireSuperAdmin, saveAdminSeoScript);
router.put("/seo/scripts/:id", requireSuperAdmin, saveAdminSeoScript);
router.delete("/seo/scripts/:id", requireSuperAdmin, removeAdminSeoScript);
router.get("/seo/products/:id", getAdminProductSeo);
router.put("/seo/products/:id", updateAdminProductSeo);
router.get("/seo/blogs/:id", getAdminBlogSeo);
router.put("/seo/blogs/:id", updateAdminBlogSeo);
router.get("/seo/media/:id", getAdminMediaSeo);
router.put("/seo/media/:id", updateAdminMediaSeo);
router.get("/seo/audit", getAdminSeoAudit);
router.get("/seo/feed-status", getAdminSeoFeedStatus);

/* DASHBOARD */

router.get(
  "/dashboard",
  getAdminDashboard
);

router.get(
  "/search",
  searchAdmin
);

router.post(
  "/media/upload",
  uploadMiddleware.single("file"),
  uploadAdminMedia
);
router.post("/media/video-upload-url", createVideoUploadUrl);
router.post("/media/video-upload-complete", completeVideoUpload);
router.delete("/media", requireAdminDeleteApproval, deleteAdminMedia);
router.get("/media/migration", getRemoteMediaMigration);
router.post("/media/migration/run", runRemoteMediaMigration);
router.use(handleMediaUploadError);

router.get("/drive", getDriveItems);
router.post("/drive/folders", createDriveFolder);
router.put("/drive/folders/:id", updateDriveFolder);
router.delete("/drive/folders/:id", requireAdminDeleteApproval, deleteDriveFolder);
router.post("/drive/files", driveUploadMiddleware.single("file"), uploadDriveFile);
router.put("/drive/files/:id", updateDriveFile);
router.delete("/drive/files/:id", requireAdminDeleteApproval, deleteDriveFile);
router.use(handleMediaUploadError);

router.get(
  "/notifications",
  requireSuperAdmin,
  getAdminNotifications
);

router.put(
  "/notifications/read",
  requireSuperAdmin,
  markAdminNotificationsRead
);

router.put(
  "/notifications/:id/read",
  requireSuperAdmin,
  markAdminNotificationsRead
);

/* ORDERS */

router.get(
  "/orders",
  getAdminOrders
);

router.post(
  "/orders",
  createAdminOrder
);

router.get(
  "/orders/print",
  requireOrderAccess,
  getAdminBulkOrderPrint
);

router.get(
  "/orders/print.pdf",
  requireOrderAccess,
  getAdminBulkOrderPrintPdf
);

router.get(
  "/orders/:id",
  getAdminOrderDetail
);

router.get(
  "/orders/:id/print",
  requireOrderAccess,
  getAdminOrderPrint
);

router.get(
  "/orders/:id/print.pdf",
  requireOrderAccess,
  getAdminOrderPrintPdf
);

router.get(
  "/orders/:id/packing",
  requireOrderAccess,
  getOrderPacking
);

router.put(
  "/orders/:id/packing",
  requireOrderAccess,
  putOrderPacking
);

router.put(
  "/orders/:id/status",
  updateAdminOrderStatus
);

router.put(
  "/orders/:id/shipment",
  updateShipment
);

router.put(
  "/orders/:id/cod-collected",
  markCodCollected
);

router.put(
  "/orders/:id/porter-booking",
  savePorterBooking
);

router.get(
  "/returns",
  getAdminReturns
);

router.post(
  "/returns",
  createReturnRequest
);

router.put(
  "/returns/:id",
  updateReturnRequest
);

/* USER MANAGEMENT / RBAC */

router.get(
  "/roles",
  getAdminRoles
);

router.post(
  "/roles",
  createAdminRole
);

router.post(
  "/staff",
  createAdminStaff
);

router.put(
  "/staff/:id",
  updateAdminStaff
);

router.delete(
  "/staff/:id",
  requireAdminDeleteApproval,
  deleteAdminStaff
);

router.get(
  "/staff/:id",
  getAdminStaffProfile
);

router.get(
  "/activity",
  requireSuperAdmin,
  getAdminActivity
);

router.get(
  "/free-pen-registrations",
  listFreePenRegistrations
);

router.get(
  "/customers",
  getAdminCustomers
);

router.post(
  "/customers",
  createAdminCustomer
);

router.get(
  "/customers/:id",
  getAdminCustomerDetail
);

router.delete(
  "/customers/:id",
  requireAdminDeleteApproval,
  deleteAdminCustomer
);

router.get(
  "/categories",
  getAdminCategories
);

router.post(
  "/categories",
  createAdminCategory
);

router.put(
  "/categories/:id",
  updateAdminCategory
);

router.delete(
  "/categories/:id",
  requireAdminDeleteApproval,
  deleteAdminCategory
);

router.post(
  "/products/import",
  importAdminProducts
);

router.get(
  "/lookups/:type",
  getLookups
);

router.get("/salesmen", getSalesmen);
router.get("/leads", getSalesLeads);
router.get("/leads/export", exportSalesLeads);
router.post("/leads", createSalesLead);
router.get("/leads/:id", getSalesLead);
router.put("/leads/:id", updateSalesLead);
router.get("/sales-catalog-products", searchSalesCatalogProducts);
router.get("/sales-catalogs", getSalesCatalogs);
router.post("/sales-catalogs", createSalesCatalog);
router.get("/sales-catalogs/:id", getSalesCatalog);
router.put("/sales-catalogs/:id", updateSalesCatalog);
router.post("/sales-catalogs/:id/duplicate", duplicateSalesCatalog);
router.post("/sales-catalogs/:id/generate", generateSalesCatalog);
router.get("/sales-catalogs/:id/download", downloadSalesCatalog);
router.post("/sales-catalogs/:id/archive", archiveSalesCatalog);
router.delete("/sales-catalogs/:id", requireAdminDeleteApproval, deleteSalesCatalog);
router.post("/sales-catalogs/:id/share", recordSalesCatalogShare);

router.get(
  "/inventory/catalog",
  getCatalogInventory
);

router.get(
  "/inventory/reconciliation",
  getInventoryReconciliation
);

router.get(
  "/inventory/reconciliation/export",
  exportInventoryReconciliation
);

router.post(
  "/inventory/busy-stock/inspect",
  busyStockUploadMiddleware,
  inspectBusyStockWorkbook
);

router.post(
  "/inventory/busy-stock/preview",
  busyStockUploadMiddleware,
  previewBusyStockWorkbook
);

router.post(
  "/inventory/busy-stock/confirm",
  busyStockUploadMiddleware,
  confirmBusyStockWorkbook
);

router.get(
  "/inventory/busy-stock/history",
  getBusyStockImportHistory
);

router.get(
  "/inventory/busy-stock/history/:id",
  getBusyStockImportDetail
);

router.get(
  "/inventory/busy-stock/correction",
  downloadBusyStockCorrection
);

router.post(
  "/inventory/busy-stock/correction",
  busyStockUploadMiddleware,
  downloadBusyStockCorrection
);

router.get(
  "/inventory/busy-stock/mapping-profiles",
  getBusyMappingProfiles
);

router.post(
  "/inventory/busy-stock/mapping-profiles",
  saveBusyMappingProfile
);

router.get(
  "/inventory/busy-stock/item-maps",
  getBusyItemMaps
);

router.post(
  "/inventory/busy-stock/item-maps",
  saveBusyItemMap
);

router.get("/inventory/counts/catalog", getCountCatalog);
router.get("/inventory/counts/sessions", getPhysicalCountSessions);
router.get("/inventory/counts/sessions/:id", getPhysicalCountSession);
router.post("/inventory/counts/sessions", savePhysicalCountDraft);
router.post("/inventory/counts/sessions/:id/submit", submitPhysicalCountSession);
router.post("/inventory/counts/sessions/:id/approve", approvePhysicalCountSession);
router.post("/inventory/counts/sessions/:id/review", reviewPhysicalCountSession);
router.post("/inventory/counts/sessions/:id/reject", rejectPhysicalCountSession);
router.post("/inventory/sheets/counts/preview", previewSheetPhysicalCounts);
router.post("/inventory/sheets/counts/stage", stageSheetPhysicalCounts);
router.post("/inventory/sheets/counts/correction", downloadSheetCountCorrection);
router.get("/inventory/counts/reconciliation", getCountReconciliation);
router.get("/inventory/counts/workflow-summary", getCountWorkflowSummary);
router.post("/inventory/counts/reconciliation/btc-prepare", prepareCountBtcCases);
router.get("/inventory/btc/prepared", getPreparedBtcCases);
router.post("/inventory/btc/prepared/:id/allocations", allocatePreparedCountBtcCase);
router.post("/inventory/counts/inspect", countUploadMiddleware, inspectPhysicalCountWorkbook);
router.post("/inventory/counts/preview", countUploadMiddleware, previewPhysicalCountWorkbook);
router.post("/inventory/counts/confirm", countUploadMiddleware, confirmPhysicalCountWorkbook);
router.get("/inventory/counts/correction", downloadPhysicalCountCorrection);
router.get("/inventory/counts/export", exportPhysicalCounts);
router.post("/inventory/counts/variant-reconciliation", reviewPhysicalVariantReconciliation);
router.post("/inventory/busy-register/inspect", busyStockUploadMiddleware, inspectBusyRegisterWorkbookRequest);
router.post("/inventory/busy-register/preview", busyStockUploadMiddleware, previewBusyRegisterWorkbookRequest);
router.post("/inventory/busy-register/confirm", busyStockUploadMiddleware, confirmBusyRegisterWorkbookRequest);
router.get("/inventory/busy-register/history", getBusyRegisterHistory);
router.get("/inventory/busy-register/correction", downloadBusyRegisterCorrection);
router.post("/inventory/busy-register/correction", busyStockUploadMiddleware, downloadBusyRegisterCorrection);
router.get("/inventory/busy-register/export", exportBusyRegisterHistory);
router.post("/inventory/busy-transactions/inspect", busyStockUploadMiddleware, inspectBusyTransactionsRequest);
router.post("/inventory/busy-transactions/preview", busyStockUploadMiddleware, previewBusyTransactionsRequest);
router.post("/inventory/busy-transactions/preview-api", previewBusyTransactionsRequest);
router.post("/inventory/busy-transactions/stage", busyStockUploadMiddleware, stageBusyTransactionsRequest);
router.post("/inventory/busy-transactions/stage-api", stageBusyTransactionsRequest);
router.get("/inventory/busy-transactions/history", getBusyTransactionHistory);
router.get("/inventory/busy-transactions/report", downloadBusyTransactionReport);
router.get("/inventory/busy-api/status", getBusyApiIntegrationStatus);
router.get("/inventory/busy-transactions/:id", getBusyTransactionBatch);
router.get("/inventory/busy-transactions/:id/report", downloadBusyTransactionReport);
router.post("/inventory/busy-transactions/:id/approve", approveBusyTransactionBatchRequest);
router.post("/inventory/busy-transactions/:id/simulate", simulateBusyTransactionPostingRequest);
router.post("/inventory/busy-transactions/:id/reverse", reverseBusyTransactionBatchRequest);
router.post("/inventory/godown/inspect", busyStockUploadMiddleware, inspectGodownWorkbookRequest);
router.post("/inventory/godown/preview", busyStockUploadMiddleware, previewGodownWorkbookRequest);
router.post("/inventory/godown/review", reviewGodownWorkbookRequest);
router.post("/inventory/godown/confirm", confirmGodownWorkbookRequest);
router.post("/inventory/godown/correction", busyStockUploadMiddleware, downloadWarehouseCorrection);
router.post("/inventory/warehouse/inspect", busyStockUploadMiddleware, inspectGodownWorkbookRequest);
router.post("/inventory/warehouse/preview", busyStockUploadMiddleware, previewGodownWorkbookRequest);
router.post("/inventory/warehouse/review", reviewGodownWorkbookRequest);
router.post("/inventory/warehouse/confirm", confirmGodownWorkbookRequest);
router.post("/inventory/warehouse/correction", busyStockUploadMiddleware, downloadWarehouseCorrection);
router.post("/inventory/btc/open", openBtcReconciliationCases);
router.get("/inventory/btc/cases", getBtcReconciliationCases);
router.get("/inventory/btc/cases/:id", getBtcReconciliationCase);
router.post("/inventory/btc/cases/:id/allocations", saveBtcReconciliationAllocations);
router.post("/inventory/btc/cases/:id/approve", approveBtcReconciliationCase);
router.post("/inventory/btc/cases/:id/reject", rejectBtcReconciliationCase);
router.post("/inventory/btc/cases/:id/confirm-posting", confirmBtcReconciliationPosting);
router.post("/inventory/btc/cases/:id/resolve", resolveBtcReconciliationCase);
router.get("/inventory/btc/export", exportBtcReconciliationCases);
router.get("/inventory/transfers/catalog", getTransferCatalog);
router.get("/inventory/transfers", getTransfers);
router.post("/inventory/transfers", saveTransfer);
router.get("/inventory/transfers/export", exportTransferWorkbook);
router.get("/inventory/transfers/:id", getTransfer);
router.get("/inventory/transfers/:id/slip", getTransferSlip);
router.post("/inventory/transfers/:id/submit", submitTransferRequest);
router.post("/inventory/transfers/:id/approve", approveTransferRequest);
router.post("/inventory/transfers/:id/reject", rejectTransferRequest);
router.post("/inventory/transfers/:id/cancel", cancelTransferRequest);
router.post("/inventory/transfers/:id/complete", completeTransferRequest);
router.get("/inventory/stock-transfers/catalog", getMovementCatalog);
router.post("/inventory/stock-transfers/preview", previewStockTransferRequest);
router.get("/inventory/stock-transfers/report", downloadStockTransferReport);
router.get("/inventory/stock-transfers", getStockTransfers);
router.post("/inventory/stock-transfers", saveStockTransferRequest);
router.get("/inventory/stock-transfers/:id", getStockTransfer);
router.post("/inventory/stock-transfers/:id/submit", submitStockTransferRequest);
router.post("/inventory/stock-transfers/:id/approve", approveStockTransferRequest);
router.post("/inventory/stock-transfers/:id/dispatch", dispatchStockTransferRequest);
router.post("/inventory/stock-transfers/:id/receive", receiveStockTransferRequest);
router.post("/inventory/stock-transfers/:id/reject", rejectStockTransferRequest);
router.post("/inventory/stock-transfers/:id/cancel", cancelStockTransferRequest);
router.post("/inventory/stock-transfers/:id/simulate", simulateStockTransferRequest);
router.post("/inventory/stock-adjustments/preview", previewInventoryAdjustmentRequest);
router.get("/inventory/stock-adjustments/report", downloadInventoryAdjustmentReport);
router.get("/inventory/stock-adjustments", getInventoryAdjustments);
router.post("/inventory/stock-adjustments", saveInventoryAdjustmentRequest);
router.get("/inventory/stock-adjustments/:id", getInventoryAdjustment);
router.post("/inventory/stock-adjustments/:id/submit", submitInventoryAdjustmentRequest);
router.post("/inventory/stock-adjustments/:id/approve", approveInventoryAdjustmentRequest);
router.post("/inventory/stock-adjustments/:id/reject", rejectInventoryAdjustmentRequest);
router.post("/inventory/stock-adjustments/:id/reverse", reverseInventoryAdjustmentRequest);
router.get("/inventory/btc/resolution", getBtcResolutionCases);
router.get("/inventory/btc/resolution/report", downloadBtcResolutionReport);
router.post("/inventory/btc/resolution/:id/allocations", allocateBtcResolutionRequest);
router.post("/inventory/btc/resolution/:id/match-sales", matchBtcSalesRequest);
router.post("/inventory/btc/resolution/:id/confirm-posting", confirmBtcResolutionRequest);
router.post("/inventory/btc/resolution/:id/resolve", resolveBtcResolutionRequest);
router.post("/inventory/btc/resolution/:id/reject", rejectBtcResolutionRequest);
router.post("/inventory/sheets/movements/preview", previewMovementSheetRequest);
router.post("/inventory/sheets/movements/stage", stageMovementSheetRequest);
router.get("/inventory/lifecycle", getOrderLifecycleMatrix);
router.post("/inventory/lifecycle/manual-policy", updateManualOrderStockPolicy);
router.post("/inventory/lifecycle/isolated-event", runIsolatedLifecycleEvent);
router.get("/inventory/sheets", getSheetFoundation);
router.post("/inventory/sheets/config", saveSheetFoundationConfig);
router.post("/inventory/sheets/fake-seed", seedFakeSheet);
router.post("/inventory/sheets/preview", previewFakeSheetSync);
router.post("/inventory/sheets/stage-counts", stageFakeSheetCounts);
router.post("/inventory/sheets/test-connection", testSheetConnection);
router.post("/inventory/sheets/initialize", initializeSheetWorksheets);
router.post("/inventory/sheets/populate", populateSheetInventory);
router.get("/inventory/sheets/staff-corrections", getStaffCorrectionReview);
router.post("/inventory/sheets/staff-corrections/preview", previewStaffCorrectionReview);
router.get("/inventory/busy-corrections", getBusyCorrectionReview);
router.post("/inventory/busy-corrections/preview", busyStockUploadMiddleware, previewBusyCorrectionReviewRequest);
router.post("/inventory/busy-corrections/stage", busyStockUploadMiddleware, stageBusyCorrectionReviewRequest);
router.post("/inventory/busy-corrections/approve", approveBusyCorrectionRequest);
router.post("/inventory/busy-corrections/bulk-approve", bulkApproveBusyCorrectionRequest);
router.post("/inventory/busy-corrections/reject", rejectBusyCorrectionRequest);
router.get("/inventory/busy-corrections/history", getBusyCorrectionHistory);
router.get("/inventory/busy-corrections/report", downloadBusyCorrectionReport);
router.post("/inventory/busy-verified-snapshots/preview", busyStockUploadMiddleware, previewVerifiedBusySnapshotRequest);
router.post("/inventory/busy-verified-snapshots/stage", busyStockUploadMiddleware, stageVerifiedBusySnapshotRequest);
router.get("/inventory/busy-verified-snapshots/history", getVerifiedBusySnapshotHistory);
router.get("/inventory/busy-verified-snapshots/report", downloadVerifiedBusySnapshotReport);
router.get("/inventory/busy-verified-snapshots/:id", getVerifiedBusySnapshot);
router.get("/inventory/busy-verified-snapshots/:id/report", downloadVerifiedBusySnapshotReport);
router.post("/inventory/busy-verified-snapshots/:id/approve", approveVerifiedBusySnapshotRequest);
router.post("/inventory/sheets/preview-sync", previewAuthorizedSheets);
router.get("/inventory/movements", getMovementHistory);
router.get("/inventory/movements/export", exportMovementHistory);
router.get("/inventory/gates", getInventoryGates);
router.post("/inventory/adjustments/prepare", prepareBusyAdjustments);
router.get("/inventory/adjustments", getBusyAdjustments);
router.get("/inventory/adjustments/export", exportBusyAdjustmentProposal);
router.get("/inventory/adjustments/:id", getBusyAdjustment);
router.post("/inventory/adjustments/:id/submit", submitBusyAdjustment);
router.post("/inventory/adjustments/:id/approve", approveBusyAdjustment);
router.post("/inventory/adjustments/:id/reject", rejectBusyAdjustment);
router.post("/inventory/adjustments/:id/confirm-posting", confirmBusyAdjustmentPosting);
router.post("/inventory/adjustments/:id/verify", verifyBusyAdjustmentPosting);
router.get("/inventory/website-sync", getWebsiteSyncFoundation);
router.post("/inventory/website-sync/policy", updateWebsiteSyncPolicy);
router.post("/inventory/website-sync/preview", previewWebsiteStockSync);
router.post("/inventory/website-sync/:id/apply", applyWebsiteStockSync);
router.get("/inventory/website-sync/:id/export", exportWebsiteStockSync);
router.get("/inventory/reports", getInventoryReports);
router.get("/inventory/reports/export", exportInventoryReports);
router.get("/inventory/manual-entry/gates", getManualEntryGates);
router.get("/inventory/manual-entry/catalog", getManualEntryCatalog);
router.get("/inventory/manual-entry/draft", getManualEntryDraft);
router.post("/inventory/manual-entry/draft", saveManualEntryDraftRequest);
router.post("/inventory/manual-entry/preview", previewManualEntryRequest);
router.post("/inventory/manual-entry/submit", submitManualEntryRequest);
router.get("/inventory/posting/gates", getInventoryPostingGates);
router.get("/inventory/posting/stock", getPostedStock);
router.get("/inventory/posting/ledger", getInventoryLedger);
router.get("/inventory/posting/sellable-policy", getSellableStockPolicyRequest);
router.post("/inventory/posting/counts", postCountsRequest);
router.post("/inventory/posting/transactions", postTransactionsRequest);
router.post("/inventory/posting/transfers", postTransferRequest);
router.post("/inventory/posting/adjustments", postAdjustmentRequest);
router.post("/inventory/posting/btc", postBtcRequest);
router.post("/inventory/posting/reverse", reversePostingRequest);
router.get("/inventory/posting/workflow/gates", getPostingWorkflowGates);
router.get("/inventory/posting/workflow/history", listPostingHistoryRequest);
router.get("/inventory/posting/workflow/:ref", getPostingWorkflowRecordRequest);
router.post("/inventory/posting/workflow/preview", previewPostingWorkflowRequest);
router.post("/inventory/posting/workflow/submit", submitPostingWorkflowRequest);
router.post("/inventory/posting/workflow/approve", approvePostingWorkflowRequest);
router.post("/inventory/posting/workflow/reject", rejectPostingWorkflowRequest);
router.post("/inventory/posting/workflow/reverse", reversePostingWorkflowRequest);

router.use(handleMediaUploadError);

router.get(
  "/inventory/products/:id/stock",
  getProductStockDetail
);

router.put(
  "/inventory/products/:id/stock",
  updateProductStock
);

router.put(
  "/inventory/products/:id/unit-config",
  confirmProductUnitConfig
);

router.get("/inventory/unit-config/missing", getMissingProductUnitConfigs);
router.get("/inventory/unit-config/summary", getProductUnitSummaries);
router.post("/inventory/unit-config/bulk", confirmProductUnitConfigsBulk);

router.get(
  "/catalogs/:catalog",
  getOperationalCatalog
);

router.post(
  "/catalogs/warehouse/products",
  saveWarehouseProduct
);

router.post(
  "/catalogs/store/products",
  saveStoreProduct
);

router.post(
  "/catalogs/store/import",
  importStoreProducts
);

router.post(
  "/catalogs/:catalog/stock",
  saveOperationalStock
);

router.post(
  "/catalogs/:catalog/movements",
  createOperationalMovement
);

router.put(
  "/catalogs/:catalog/movements/:id/approval",
  requireSuperAdmin,
  approveOperationalMovement
);

router.post(
  "/bulk/:entity",
  (req, res, next) => String(req.body?.action || "").toLowerCase() === "delete" ? requireAdminDeleteApproval(req, res, next) : next(),
  bulkAction
);

router.get(
  "/exports/:type",
  exportAdminXlsx
);

/* BRANDS */

router.get(
  "/brands",
  getAdminBrands
);

router.post(
  "/brands",
  createAdminBrand
);

router.get(
  "/brands/:id",
  getAdminBrandDetail
);

router.put(
  "/brands/:id",
  updateAdminBrand
);

router.patch(
  "/brands/:id/status",
  updateAdminBrandStatus
);

router.patch(
  "/brands/:id/featured",
  updateAdminBrandFeatured
);

router.delete(
  "/brands/:id",
  requireAdminDeleteApproval,
  deleteAdminBrand
);

router.put(
  "/brands/:id/restore",
  restoreAdminBrand
);

/* TAGS AND COLLECTIONS */

router.get(
  "/tags",
  getTags
);

router.post(
  "/tags",
  createAdminTag
);

router.put(
  "/tags/:id",
  updateAdminTag
);

router.patch(
  "/tags/:id/status",
  updateAdminTagStatus
);

router.delete(
  "/tags/:id",
  requireAdminDeleteApproval,
  deleteAdminTag
);

router.post(
  "/tags/bulk-delete",
  requireAdminDeleteApproval,
  bulkDeleteAdminTags
);

router.get(
  "/collections",
  getAdminCollections
);

router.post(
  "/collections/preview",
  previewAdminCollection
);

router.post(
  "/collections",
  createAdminCollection
);

router.get(
  "/collections/:id",
  getAdminCollectionDetail
);

router.put(
  "/collections/:id",
  updateAdminCollection
);

router.patch(
  "/collections/:id/status",
  updateAdminCollectionStatus
);

router.delete(
  "/collections/:id",
  requireAdminDeleteApproval,
  deleteAdminCollection
);

/* HOMEPAGE — Our Bestsellers (STEP 39-M) + sections (39-O2) + images (40-A) */
router.get("/homepage/bestsellers", getAdminHomepageBestsellers);
router.put("/homepage/bestsellers", updateAdminHomepageBestsellers);
router.get("/homepage/sections", getAdminHomepageSections);
router.get("/homepage/sections/:sectionKey", getAdminHomepageSection);
router.put("/homepage/sections/:sectionKey", updateAdminHomepageSection);
router.get("/homepage/images", getAdminHomepageImages);
router.get("/homepage/images/library", getAdminHomepageImageLibrary);
router.get("/homepage/images/:slotKey", getAdminHomepageImage);
router.put("/homepage/images/:slotKey", updateAdminHomepageImage);
router.post(
  "/homepage/images/:slotKey/upload",
  uploadMiddleware.single("file"),
  uploadAdminHomepageImage
);

/* MENUS */

router.get(
  "/menus",
  getAdminMenus
);

router.get(
  "/menus/references",
  getMenuReferences
);

router.get(
  "/menus/:id/brands",
  getAdminMenuBrands
);

router.put(
  "/menus/:id/brands",
  updateAdminMenuBrands
);

router.post(
  "/menus",
  createAdminMenu
);

router.put(
  "/menus/reorder",
  reorderAdminMenus
);

router.put(
  "/menus/:id",
  updateAdminMenu
);

router.post(
  "/menus/:id/duplicate",
  duplicateAdminMenu
);

router.post(
  "/menus/:id/restore",
  restoreAdminMenu
);

router.delete(
  "/menus/:id",
  requireAdminDeleteApproval,
  deleteAdminMenu
);

/* CORPORATE ENQUIRIES */

router.get(
  "/corporate-enquiries",
  getAdminCorporateEnquiries
);

router.get(
  "/corporate-enquiries/:id",
  getAdminCorporateEnquiryDetail
);

router.put(
  "/corporate-enquiries/:id",
  updateAdminCorporateEnquiry
);

/* BUNDLES */

router.get(
  "/bundles",
  getAdminBundles
);

router.post(
  "/bundles",
  createAdminBundle
);

router.get(
  "/bundles/:id",
  getAdminBundleDetail
);

router.put(
  "/bundles/:id",
  updateAdminBundle
);

router.delete(
  "/bundles/:id",
  requireAdminDeleteApproval,
  deleteAdminBundle
);

/* OPERATIONS */

router.get(
  "/inventory",
  getAdminInventory
);

router.get(
  "/warehouse",
  getAdminWarehouse
);

router.post(
  "/warehouse/products",
  createWarehouseProduct
);

router.post(
  "/warehouse/stock",
  createWarehouseStock
);

router.post(
  "/warehouse/movements",
  createStockMovement
);

router.put(
  "/warehouse/movements/:id/approval",
  approveStockMovement
);

router.get(
  "/store-settings",
  getAdminStoreSettings
);

router.put(
  "/store-settings/:key",
  updateAdminStoreSetting
);

router.get(
  "/tax-rules",
  getAdminTaxRules
);

router.post(
  "/tax-rules",
  createAdminTaxRule
);

router.put(
  "/tax-rules/:id",
  updateAdminTaxRule
);

router.delete(
  "/tax-rules/:id",
  requireAdminDeleteApproval,
  deleteAdminTaxRule
);

router.get(
  "/shipping",
  getCommerceShipping
);

router.put(
  "/shipping/packaging-allowance",
  updatePackagingAllowance
);

import {
  calculateAdminWeight,
  checkAdminServiceability,
  getDelhiveryStatus,
  getShippingDataAudit,
  previewDelhiveryBooking,
  listDelhiveryShipments,
  previewDelhiveryLabels,
  previewDelhiveryManifest,
  previewDelhiveryPickup,
  postPickupRequest,
  getDelhiveryPickupRequests,
  previewDelhiveryPickupReconciliation,
  postDelhiveryPickupReconciliation,
  previewDelhiveryDispatchPrep,
  previewDelhiveryTracking,
  previewDelhiveryReturns,
  previewDelhiveryReverseBooking,
  postDelhiveryReverseBooking,
  previewDelhiveryAccounts,
  exportDelhiveryAccounts,
  requireFinanceAccess,
  requireOrderAccess,
  getOrderPacking,
  putOrderPacking,
  previewDelhiveryLifecycle,
  listDelhiveryNotifications,
  postRetryDelhiveryNotification,
  previewDelhiveryPolicy,
  reportDelhiveryExpenses,
  getCourierExpenses,
  postCourierExpense,
  putCourierExpense,
  exportCourierExpenses,
  previewDelhiveryWalletImport,
  previewDelhiveryWalletReportUpload,
  walletReportUploadMiddleware,
  postDelhiveryWalletImport,
  getDelhiveryWalletTransactions,
  exportDelhiveryWalletTransactions,
  previewDelhiverySettlementImport,
  postDelhiverySettlementImport,
  getDelhiveryCodReceivables,
  exportDelhiveryCodReceivables,
  getDelhiverySettlementDiscrepancies,
  previewDelhiveryInvoiceImport,
  postDelhiveryInvoiceImport,
  getDelhiveryFinanceDashboard,
  exportDelhiveryFinanceDashboard,
  previewDelhiveryBankCreditMatch,
  officialFinanceUploadMiddleware,
  previewDelhiveryOfficialFinance,
  previewDelhiveryOfficialBankReconciliation,
  postDelhiveryOfficialFinanceImport,
  postDelhiveryOfficialWalletOverlap,
  getDelhiveryOfficialFinanceImports,
  exportDelhiveryOfficialFinanceImports,
  getDelhiveryOfficialFinanceDiscrepancies,
  exportDelhiveryOfficialFinanceDiscrepancies,
  getDelhiveryOfficialFinanceLedger,
  exportDelhiveryOfficialFinanceLedger,
  postInternalManifest,
  postBookShipment,
  postCancelShipment,
  listDelhiveryCancellations,
  postDelhiveryNdrAction,
  postDelhiveryNdrReconciliation,
  listDelhiveryNdrActions,
  postDelhiveryRtoReconciliation,
  postRtoPhysicalReceipt,
  postReturnApproval,
  postReturnPhysicalReceipt,
  postReturnInspection,
  postReturnStockRestoration,
  postReturnRefund,
  postReturnRefundReconciliation,
  postReturnCodPayout,
  listReturnOperations,
  postMockTracking,
  getMockTracking,
  getReconciliation,
  postReviewReconciliation,
  downloadMockLabel,
  getManifestHistory,
  downloadManifest,
  quoteAdminShipping,
  requireShippingAccess,
} from "../controllers/delhivery-admin.controller.js";

import {
  bulkAssignPackagingEligibility,
  deactivatePackagingEligibility,
  deactivatePackagingMaster,
  getPackagingMaster,
  getPackagingReadinessReport,
  exportPackagingMeasurementWorkbook,
  importPackagingMeasurementWorkbook,
  listPackagingAuditLog,
  listPackagingEligibility,
  listPackagingMaster,
  listPackagingMeasurementHistory,
  removePackagingMaster,
  requirePackagingManageAccess,
  requirePackagingReadAccess,
  requirePackagingVerifyAccess,
  revokePackagingVerification,
  savePackagingMaster,
  submitPackagingMeasurements,
  upsertPackagingEligibility,
  verifyPackagingMeasurements,
  activatePackagingMaster,
} from "../controllers/packaging-master.controller.js";

router.get("/packaging/reports/readiness", requirePackagingReadAccess, getPackagingReadinessReport);
router.get("/packaging/reports/measurements/export", requirePackagingReadAccess, exportPackagingMeasurementWorkbook);
router.post("/packaging/reports/measurements/import", requirePackagingManageAccess, importPackagingMeasurementWorkbook);
router.post("/packaging/eligibility/bulk", requirePackagingManageAccess, bulkAssignPackagingEligibility);
router.get("/packaging", requirePackagingReadAccess, listPackagingMaster);
router.get("/packaging/:id", requirePackagingReadAccess, getPackagingMaster);
router.post("/packaging", requirePackagingManageAccess, savePackagingMaster);
router.put("/packaging/:id", requirePackagingManageAccess, savePackagingMaster);
router.delete("/packaging/:id", requirePackagingManageAccess, removePackagingMaster);
router.post("/packaging/:id/measurements", requirePackagingManageAccess, submitPackagingMeasurements);
router.post("/packaging/:id/verify", requirePackagingVerifyAccess, verifyPackagingMeasurements);
router.post("/packaging/:id/unverify", requirePackagingVerifyAccess, revokePackagingVerification);
router.post("/packaging/:id/activate", requirePackagingManageAccess, activatePackagingMaster);
router.post("/packaging/:id/deactivate", requirePackagingManageAccess, deactivatePackagingMaster);
router.get("/packaging/:id/eligibility", requirePackagingManageAccess, listPackagingEligibility);
router.put("/packaging/:id/eligibility", requirePackagingManageAccess, upsertPackagingEligibility);
router.delete("/packaging/eligibility/:eligibilityId", requirePackagingManageAccess, deactivatePackagingEligibility);
router.get("/packaging/:id/history", requirePackagingReadAccess, listPackagingMeasurementHistory);
router.get("/packaging/:id/audit", requirePackagingReadAccess, listPackagingAuditLog);

router.get("/delhivery/status", requireShippingAccess, getDelhiveryStatus);
router.post("/delhivery/serviceability", requireShippingAccess, checkAdminServiceability);
router.post("/delhivery/weight", requireShippingAccess, calculateAdminWeight);
router.post("/delhivery/quote", requireShippingAccess, quoteAdminShipping);
router.get("/delhivery/audit", requireShippingAccess, getShippingDataAudit);
router.get("/delhivery/preview", requireShippingAccess, previewDelhiveryBooking);
router.get("/delhivery/shipments", requireShippingAccess, listDelhiveryShipments);
router.post("/delhivery/labels/preview", requireShippingAccess, previewDelhiveryLabels);
router.post("/delhivery/manifests/preview", requireShippingAccess, previewDelhiveryManifest);
router.post("/delhivery/pickups/preview", requireShippingAccess, previewDelhiveryPickup);
router.post("/delhivery/pickups", requireShippingAccess, postPickupRequest);
router.get("/delhivery/pickups", requireShippingAccess, getDelhiveryPickupRequests);
router.post("/delhivery/pickups/reconciliation/preview", requireShippingAccess, previewDelhiveryPickupReconciliation);
router.post("/delhivery/pickups/:id/reconcile", requireShippingAccess, postDelhiveryPickupReconciliation);
router.post("/delhivery/dispatch-prep/preview", requireShippingAccess, previewDelhiveryDispatchPrep);
router.post("/delhivery/tracking/preview", requireShippingAccess, previewDelhiveryTracking);
router.post("/delhivery/returns/preview", requireShippingAccess, previewDelhiveryReturns);
router.post("/delhivery/returns/reverse/preview", requireShippingAccess, previewDelhiveryReverseBooking);
router.post("/delhivery/returns/reverse/book", requireShippingAccess, postDelhiveryReverseBooking);
router.post("/delhivery/accounts/preview", requireFinanceAccess, previewDelhiveryAccounts);
router.post("/delhivery/accounts/export", requireFinanceAccess, exportDelhiveryAccounts);
router.post("/delhivery/lifecycle/preview", requireShippingAccess, previewDelhiveryLifecycle);
router.get("/delhivery/notifications", requireShippingAccess, listDelhiveryNotifications);
router.post("/delhivery/notifications/:id/retry", requireShippingAccess, postRetryDelhiveryNotification);
router.post("/delhivery/policy/preview", requireShippingAccess, previewDelhiveryPolicy);
router.post("/delhivery/policy/expenses", requireFinanceAccess, reportDelhiveryExpenses);
router.get("/delhivery/expenses", requireFinanceAccess, getCourierExpenses);
router.post("/delhivery/expenses", requireFinanceAccess, postCourierExpense);
router.put("/delhivery/expenses/:id", requireFinanceAccess, putCourierExpense);
router.get("/delhivery/expenses/export", requireFinanceAccess, exportCourierExpenses);
router.post("/delhivery/finance/wallet/preview", requireFinanceAccess, previewDelhiveryWalletImport);
router.post(
  "/delhivery/finance/wallet/preview-xlsx",
  requireFinanceAccess,
  (req, res, next) => {
    walletReportUploadMiddleware(req, res, (error) => {
      if (!error) return next();
      const code = error.code === "LIMIT_FILE_SIZE" ? "FILE_TOO_LARGE" : (error.code || "FILE_TYPE");
      return res.status(422).json({
        ok: false,
        code,
        persistEnabled: false,
        providerFormatVerified: false,
        posted: false,
      });
    });
  },
  previewDelhiveryWalletReportUpload
);
router.post("/delhivery/finance/wallet/import", requireFinanceAccess, postDelhiveryWalletImport);
router.get("/delhivery/finance/wallet", requireFinanceAccess, getDelhiveryWalletTransactions);
router.get("/delhivery/finance/wallet/export", requireFinanceAccess, exportDelhiveryWalletTransactions);
router.post("/delhivery/finance/settlements/preview", requireFinanceAccess, previewDelhiverySettlementImport);
router.post("/delhivery/finance/settlements/import", requireFinanceAccess, postDelhiverySettlementImport);
router.get("/delhivery/finance/cod-receivables", requireFinanceAccess, getDelhiveryCodReceivables);
router.get("/delhivery/finance/cod-receivables/export", requireFinanceAccess, exportDelhiveryCodReceivables);
router.get("/delhivery/finance/discrepancies", requireFinanceAccess, getDelhiverySettlementDiscrepancies);
router.post("/delhivery/finance/invoices/preview", requireFinanceAccess, previewDelhiveryInvoiceImport);
router.post("/delhivery/finance/invoices/import", requireFinanceAccess, postDelhiveryInvoiceImport);
router.get("/delhivery/finance/dashboard", requireFinanceAccess, getDelhiveryFinanceDashboard);
router.get("/delhivery/finance/dashboard/export", requireFinanceAccess, exportDelhiveryFinanceDashboard);
router.post("/delhivery/finance/bank-credits/preview", requireFinanceAccess, previewDelhiveryBankCreditMatch);
router.post("/delhivery/finance/official/preview", requireFinanceAccess, officialFinanceUploadMiddleware, previewDelhiveryOfficialFinance);
router.post("/delhivery/finance/official/bank-reconciliation/preview", requireFinanceAccess, previewDelhiveryOfficialBankReconciliation);
router.post("/delhivery/finance/official/import", requireFinanceAccess, officialFinanceUploadMiddleware, postDelhiveryOfficialFinanceImport);
router.post("/delhivery/finance/official/overlap/resolve", requireFinanceAccess, postDelhiveryOfficialWalletOverlap);
router.get("/delhivery/finance/official/imports", requireFinanceAccess, getDelhiveryOfficialFinanceImports);
router.get("/delhivery/finance/official/imports/export", requireFinanceAccess, exportDelhiveryOfficialFinanceImports);
router.get("/delhivery/finance/official/discrepancies", requireFinanceAccess, getDelhiveryOfficialFinanceDiscrepancies);
router.get("/delhivery/finance/official/discrepancies/export", requireFinanceAccess, exportDelhiveryOfficialFinanceDiscrepancies);
router.get("/delhivery/finance/official/ledger", requireFinanceAccess, getDelhiveryOfficialFinanceLedger);
router.get("/delhivery/finance/official/ledger/export", requireFinanceAccess, exportDelhiveryOfficialFinanceLedger);
router.post("/delhivery/bookings", requireShippingAccess, postBookShipment);
router.post("/delhivery/shipments/:id/cancel", requireShippingAccess, postCancelShipment);
router.get("/delhivery/cancellations", requireShippingAccess, listDelhiveryCancellations);
router.post("/delhivery/shipments/:id/ndr", requireShippingAccess, postDelhiveryNdrAction);
router.post("/delhivery/ndr/:id/reconcile", requireShippingAccess, postDelhiveryNdrReconciliation);
router.get("/delhivery/ndr", requireShippingAccess, listDelhiveryNdrActions);
router.post("/delhivery/shipments/:id/rto/reconcile", requireShippingAccess, postDelhiveryRtoReconciliation);
router.post("/delhivery/rto/:id/receipt", requireShippingAccess, postRtoPhysicalReceipt);
router.post("/returns/:id/approve", postReturnApproval);
router.post("/returns/:id/receipt", postReturnPhysicalReceipt);
router.post("/returns/inspections/:id", postReturnInspection);
router.post("/returns/inspections/:id/restore", postReturnStockRestoration);
router.post("/returns/inspections/:id/refund", postReturnRefund);
router.post("/returns/refunds/:id/reconcile", postReturnRefundReconciliation);
router.post("/returns/refunds/:id/cod-payout", postReturnCodPayout);
router.get("/returns/operations", listReturnOperations);
router.post("/delhivery/shipments/:id/tracking", requireShippingAccess, postMockTracking);
router.get("/delhivery/shipments/:id/tracking", requireShippingAccess, getMockTracking);
router.get("/delhivery/reconciliation", requireShippingAccess, getReconciliation);
router.post("/delhivery/reconciliation/:id/review", requireShippingAccess, postReviewReconciliation);
router.get("/delhivery/shipments/:id/label", requireShippingAccess, downloadMockLabel);
router.post("/delhivery/manifests", requireShippingAccess, postInternalManifest);
router.get("/delhivery/manifests", requireShippingAccess, getManifestHistory);
router.get("/delhivery/manifests/:id/pdf", requireShippingAccess, downloadManifest);

router.post(
  "/shipping/rules",
  createCommerceShippingRule
);

router.put(
  "/shipping/rules/:id",
  updateCommerceShippingRule
);

router.delete(
  "/shipping/rules/:id",
  requireAdminDeleteApproval,
  deleteShippingRule
);

router.get(
  "/payments",
  getAdminPayments
);

router.post(
  "/payments/reconcile-webhooks",
  reconcileAdminPaymentWebhooks
);

router.post(
  "/payments/reconcile-captured",
  reconcileAdminCapturedPayments
);

router.get(
  "/payments/uncertain-holds",
  listUncertainPaymentHolds
);

router.post(
  "/payments/uncertain-holds/:orderNumber/recheck",
  recheckUncertainPaymentHold
);

router.get(
  "/payment-settings",
  getPaymentSettings
);

router.put(
  "/payment-settings",
  updatePaymentSettings
);

router.put(
  "/payment-settings/shipping-contribution",
  updateShippingContribution
);

router.post(
  "/payment-settings/partial-cod-rules",
  savePartialCodRule
);

router.delete(
  "/payment-settings/partial-cod-rules/:id",
  requireAdminDeleteApproval,
  deletePartialCodRule
);

router.put(
  "/payments/gst-return/:id",
  updateGstReturnStatus
);

/* REFERRALS / AFFILIATES */

router.get(
  "/referrals/settings",
  getAdminReferralSettings
);

router.put(
  "/referrals/settings",
  updateAdminReferralSettings
);

router.get(
  "/referrals/commission-rules",
  getAdminCommissionRules
);

router.post(
  "/referrals/commission-rules",
  saveAdminCommissionRule
);

router.put(
  "/referrals/commission-rules/:id",
  saveAdminCommissionRule
);

router.delete(
  "/referrals/commission-rules/:id",
  requireAdminDeleteApproval,
  deleteAdminCommissionRule
);

router.get(
  "/referrals/customers",
  getAdminReferralCustomers
);

router.get(
  "/referrals/ledger",
  getAdminReferralLedger
);

router.post(
  "/referrals/manual-adjustments",
  createAdminManualAdjustment
);

router.get(
  "/referrals/reports",
  getAdminReferralReports
);

router.get(
  "/affiliate-applications",
  getAdminAffiliateApplications
);

router.patch(
  "/affiliate-applications/:id",
  updateAdminAffiliateApplication
);

router.get(
  "/affiliates",
  getAdminAffiliates
);

router.post(
  "/affiliates",
  createAdminAffiliate
);

router.put(
  "/affiliates/:id",
  updateAdminAffiliate
);

router.patch(
  "/affiliates/:id",
  updateAdminAffiliate
);

router.get(
  "/wallet/withdrawals",
  getAdminWithdrawals
);

router.patch(
  "/wallet/withdrawals/:id",
  updateAdminWithdrawal
);

/* DISCOUNTS */

router.get(
  "/discounts",
  getAdminDiscounts
);

router.get(
  "/discounts/export",
  exportAdminDiscounts
);

router.get(
  "/discounts/analytics",
  getAdminDiscountAnalytics
);

router.post(
  "/discounts",
  createAdminDiscount
);

router.get(
  "/discounts/:id",
  getAdminDiscountDetail
);

router.put(
  "/discounts/:id",
  updateAdminDiscount
);

router.patch(
  "/discounts/:id/status",
  updateAdminDiscountStatus
);

router.post(
  "/discounts/:id/duplicate",
  duplicateAdminDiscount
);

router.delete(
  "/discounts/:id",
  requireAdminDeleteApproval,
  deleteAdminDiscount
);

/* TASKS / HR */

router.get(
  "/tasks",
  getTasks
);

router.post(
  "/tasks",
  requireSuperAdmin,
  createTask
);

router.put(
  "/tasks/assignments/:id",
  updateTaskAssignment
);

router.get(
  "/hr",
  getHrSummary
);

router.post(
  "/hr/attendance",
  saveHrAttendance
);

router.post(
  "/notifications/refresh-low-stock",
  requireSuperAdmin,
  refreshAdminLowStock
);

router.get(
  "/newsletter",
  getNewsletterSubscribers
);

router.put(
  "/newsletter/:id",
  updateNewsletterSubscriber
);

/* BLOG */

router.get(
  "/blog",
  getAdminBlogPosts
);

router.post(
  "/blog",
  saveAdminBlogPost
);

router.put(
  "/blog/:id",
  saveAdminBlogPost
);

router.delete(
  "/blog/:id",
  requireAdminDeleteApproval,
  deleteAdminBlogPostPersistent
);

/* PROFILE */

router.get(
  "/profile",
  getAdminProfile
);

router.put(
  "/profile",
  updateAdminProfile
);

router.post(
  "/profile/upload-image",
  uploadAdminProfileImage
);

router.post(
  "/logout",
  logoutAdmin
);

router.put(
  "/security/two-factor",
  updateAdminTwoFactor
);

router.post(
  "/security/request-otp",
  requestAdminSecurityOtp
);

router.post(
  "/security/reset-api",
  resetAdminApiAccess
);

router.post(
  "/security/terminate-sessions",
  terminateAdminSessions
);

router.put(
  "/security/change-password",
  changeAdminPassword
);

/* STAFF */

router.get(
  "/staff",
  getAdminStaff
);

/* GODOWNS */

router.get(
  "/godowns",
  getAdminGodowns
);

/* SUPPLIERS */

router.get(
  "/suppliers",
  getAdminSuppliersData
);

router.post(
  "/suppliers",
  createAdminSupplier
);

router.put(
  "/suppliers/:id",
  updateAdminSupplier
);

router.delete(
  "/suppliers/:id",
  requireAdminDeleteApproval,
  deleteAdminSupplier
);

/* REPORTS */

router.get(
  "/reports",
  getAdminReportsData
);

/* BILLING */

router.get(
  "/billing",
  getAdminBillingData
);

router.post(
  "/billing",
  createAdminBill
);

router.post(
  "/billing/:id/send",
  sendAdminBill
);

router.get(
  "/billing/:id/pdf",
  downloadAdminBillPdf
);

export default router;
