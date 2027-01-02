import express from "express";
import { createProductRequest } from "../controllers/product-request.controller.js";
import { requireRecaptcha } from "../middleware/recaptcha.middleware.js";
import { rateLimit } from "../middleware/rate-limit.js";

const router = express.Router();

router.post(
  "/",
  rateLimit({ windowMs: 15 * 60 * 1000, max: 8 }),
  requireRecaptcha("product_request", { minScore: 0.5 }),
  createProductRequest
);

export default router;
