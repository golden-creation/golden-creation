import express from "express";
import {
  createCheckoutQuote,
  createCheckoutShippingPilotPaymentPreview,
  createCheckoutShippingPilotQuote,
  createRazorpayOrder,
  getPaymentStatus,
  previewCheckoutWeight,
  previewPaymentEligibility,
  verifyRazorpayPayment,
} from "../controllers/checkout.controller.js";
import { bindCustomerCheckout, customerCheckout, requireCustomer } from "../middleware/customer-auth.middleware.js";
import { checkoutShippingPilotQuoteRateLimit } from "../middleware/rate-limit.js";

const router = express.Router();
const pilotQuoteRateLimit = checkoutShippingPilotQuoteRateLimit();

router.post("/quote", ...customerCheckout(createCheckoutQuote));
router.post(
  "/pilot-quote",
  requireCustomer,
  pilotQuoteRateLimit,
  (req, res) => {
    bindCustomerCheckout(req);
    return createCheckoutShippingPilotQuote(req, res);
  }
);
router.post(
  "/pilot-payment-preview",
  requireCustomer,
  pilotQuoteRateLimit,
  (req, res) => {
    bindCustomerCheckout(req);
    return createCheckoutShippingPilotPaymentPreview(req, res);
  }
);
router.post("/weight-preview", previewCheckoutWeight);
router.post("/payment-preview", previewPaymentEligibility);
router.post("/payments/razorpay/order", ...customerCheckout(createRazorpayOrder));
router.post("/payments/razorpay/verify", requireCustomer, verifyRazorpayPayment);
router.get("/payments/:orderNumber/status", requireCustomer, getPaymentStatus);

export default router;
