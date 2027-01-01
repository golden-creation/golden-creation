import express from "express";
import {
  createCheckoutQuote,
  createRazorpayOrder,
  getPaymentStatus,
  previewCheckoutWeight,
  previewPaymentEligibility,
  verifyRazorpayPayment,
} from "../controllers/checkout.controller.js";
import { customerCheckout, requireCustomer } from "../middleware/customer-auth.middleware.js";

const router = express.Router();

router.post("/quote", ...customerCheckout(createCheckoutQuote));
router.post("/weight-preview", previewCheckoutWeight);
router.post("/payment-preview", previewPaymentEligibility);
router.post("/payments/razorpay/order", ...customerCheckout(createRazorpayOrder));
router.post("/payments/razorpay/verify", requireCustomer, verifyRazorpayPayment);
router.get("/payments/:orderNumber/status", requireCustomer, getPaymentStatus);

export default router;
