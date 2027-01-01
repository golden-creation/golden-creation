export const NEUTRAL_SHIPPING_ANNOUNCEMENT =
  "SHIPPING CHARGES, IF APPLICABLE, ARE SHOWN BEFORE CHECKOUT IS COMPLETED | ₹1,000–₹3,000 — FULL COD OR ONLINE PAYMENT | ABOVE ₹3,000 — 20% ADVANCE PAYMENT AND 80% COD OR FULL ONLINE PAYMENT | COD AND PARTIAL COD AVAILABLE FOR APPROVED DELHI-NCR PIN CODES ONLY | PORTER AVAILABLE IN APPROVED DELHI-NCR AREAS WITH FULL ADVANCE PAYMENT, DELIVERY CHARGES EXTRA.";

export const NEUTRAL_SHIPPING_POLICY_ITEMS = [
  "Shipping charges, if applicable, are shown before checkout is completed.",
  "Porter charges are paid by the customer to Porter.",
];

export const CLOSED_GATE_ANNOUNCEMENT =
  "ORDERS BELOW ₹1,000 — ONLINE PAYMENT ONLY, ₹99 STANDARD DELIVERY | ₹1,000–₹3,000 — FULL COD OR ONLINE PAYMENT | ABOVE ₹3,000 — 20% ADVANCE PAYMENT AND 80% COD OR FULL ONLINE PAYMENT | FREE STANDARD DELIVERY ON ORDERS OF ₹1,000 AND ABOVE | COD AND PARTIAL COD AVAILABLE FOR APPROVED DELHI-NCR PIN CODES ONLY | PORTER AVAILABLE IN APPROVED DELHI-NCR AREAS WITH FULL ADVANCE PAYMENT, DELIVERY CHARGES EXTRA.";

export const CLOSED_GATE_SHIPPING_POLICY_ITEMS = [
  "Shipping charges, if applicable, are shown before checkout is completed.",
  "Orders below ₹1,000 pay ₹99 Standard delivery. Orders of ₹1,000 and above receive free Standard delivery.",
  "Porter charges are paid by the customer to Porter.",
];

export const ACTIVATED_SHIPPING_ANNOUNCEMENT =
  "STANDARD DELIVERY USES THE VERIFIED COURIER CHARGE INCLUDING COD HANDLING AND GST | ORDERS ABOVE ₹1,000 — GOLDEN CREATION CONTRIBUTES UP TO ₹99 OF THAT TOTAL CHARGE | ₹1,000–₹3,000 — FULL COD OR ONLINE PAYMENT | ABOVE ₹3,000 — 20% ADVANCE PAYMENT AND 80% COD OR FULL ONLINE PAYMENT | COD AND PARTIAL COD AVAILABLE FOR APPROVED DELHI-NCR PIN CODES ONLY AFTER COURIER COD SERVICEABILITY IS VERIFIED | PORTER AVAILABLE IN APPROVED DELHI-NCR AREAS WITH FULL ADVANCE PAYMENT, DELIVERY CHARGES EXTRA.";

export const ACTIVATED_SHIPPING_POLICY_ITEMS = [
  "Shipping charges, if applicable, are shown before checkout is completed.",
  "Orders of ₹1,000 or less pay the full applicable Standard courier charge, including COD handling and GST when those apply.",
  "Orders above ₹1,000 receive Golden Creation contribution of up to ₹99 of the applicable courier charge, including shipping, COD handling and GST. The customer pays any remaining amount.",
  "COD handling and GST are included once in the applicable courier charge and are not added again.",
  "If a shipping quote cannot be calculated, checkout is blocked until a fresh quote is available.",
  "Porter charges are paid by the customer to Porter.",
];

export function shippingPolicyCopy({ liveCheckoutShipping = false, policyUnavailable = false } = {}) {
  if (policyUnavailable) {
    return {
      announcement: NEUTRAL_SHIPPING_ANNOUNCEMENT,
      shippingCharges: NEUTRAL_SHIPPING_POLICY_ITEMS,
    };
  }
  return liveCheckoutShipping
    ? {
        announcement: ACTIVATED_SHIPPING_ANNOUNCEMENT,
        shippingCharges: ACTIVATED_SHIPPING_POLICY_ITEMS,
      }
    : {
        announcement: CLOSED_GATE_ANNOUNCEMENT,
        shippingCharges: CLOSED_GATE_SHIPPING_POLICY_ITEMS,
      };
}
