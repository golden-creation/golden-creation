import express from "express";

import {
  createOrder,
  downloadOrderInvoice,
  getCustomerOrders,
} from "../controllers/order.controller.js";
import { customerCheckout, requireCustomer } from "../middleware/customer-auth.middleware.js";

const router = express.Router();

router.post("/", ...customerCheckout(createOrder));
router.get("/:orderNumber/invoice", requireCustomer, downloadOrderInvoice);
router.get("/", requireCustomer, getCustomerOrders);

export default router;
