import express from "express";
import {
  getProducts,
  getVariantFilters,
  getProduct,
  getProductVariantDetail,
  updateProductVariantDetail,
  createProduct,
  updateProduct,
  deleteProduct,
  requireProductWriteAuth,
} from "../controllers/product.fallback.controller.js";
import {
  createProductReview,
  getProductReviews,
} from "../controllers/review.controller.js";
import { requireRecaptcha } from "../middleware/recaptcha.middleware.js";
import { requireCustomer } from "../middleware/customer-auth.middleware.js";
import { requireProductDeleteApproval } from "../controllers/removal-requests.controller.js";

const router = express.Router();

router.get("/", getProducts);
router.get("/variant-filters", getVariantFilters);
router.get("/:id/reviews", getProductReviews);
router.post(
  "/:id/reviews",
  requireCustomer,
  requireRecaptcha("product_review", { minScore: 0.5 }),
  (req, res) => {
    req.body = {
      ...(req.body || {}),
      email: req.customer.email || "",
      phone: req.customer.phone || "",
    };
    return createProductReview(req, res);
  }
);
router.get("/:id/variants", getProductVariantDetail);
router.put("/:id/variants", requireProductWriteAuth, updateProductVariantDetail);
router.get("/:id", getProduct);

router.post("/", requireProductWriteAuth, createProduct);
router.put("/:id", requireProductWriteAuth, updateProduct);
router.delete("/:id", requireProductDeleteApproval, deleteProduct);

export default router;
