import express from "express";

import {
  createReturnRequest,
  getCustomerReturns,
  getPublicBlog,
  getPublicBlogPost,
  subscribeNewsletter,
  unsubscribeNewsletter,
} from "../controllers/expansion.controller.js";
import { streamSharedCatalog } from "../controllers/sales.controller.js";
import { requireCustomer } from "../middleware/customer-auth.middleware.js";

const router = express.Router();

router.post("/newsletter/subscribe", subscribeNewsletter);
router.post("/newsletter/unsubscribe", unsubscribeNewsletter);
router.get("/blog", getPublicBlog);
router.get("/blog/:slug", getPublicBlogPost);
router.get("/catalogs/share/:token", streamSharedCatalog);
router.post("/returns", requireCustomer, (req, res) => {
  req.body = {
    ...(req.body || {}),
    userId: req.customer.id,
    email: req.customer.email || "",
    phone: req.customer.phone || "",
  };
  return createReturnRequest(req, res);
});
router.get("/returns", requireCustomer, getCustomerReturns);

export default router;
