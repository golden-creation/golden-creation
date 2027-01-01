import express from "express";

import { getCheckoutShippingPolicy, getStoreTaxRules } from "../controllers/store.controller.js";

const router = express.Router();

router.get("/tax-rules", getStoreTaxRules);
router.get("/checkout-shipping-policy", getCheckoutShippingPolicy);

export default router;
