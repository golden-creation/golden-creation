/**
 * Checkout contact rules. No network, database, or environment access.
 * A leading 91 or a single leading 0 is removed before the 10-digit check.
 */

export function normalizeIndianMobile(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) {
    return {
      ok: false,
      mobile: "",
      code: "MOBILE_INVALID",
      message: "Enter a valid 10-digit Indian mobile number.",
    };
  }
  return { ok: true, mobile: digits, code: "", message: "" };
}

export function normalizeIndianCheckoutPin(value) {
  const pin = String(value ?? "").replace(/\D/g, "");
  if (!/^[1-9]\d{5}$/.test(pin)) {
    return {
      ok: false,
      pin: "",
      code: "PIN_INVALID",
      message: "Enter a valid 6-digit PIN code.",
    };
  }
  return { ok: true, pin, code: "", message: "" };
}

export function assertCheckoutCustomerContact(customer = {}) {
  const mobile = normalizeIndianMobile(customer.phoneNumber || customer.phone || customer.customer_phone);
  const pin = normalizeIndianCheckoutPin(customer.zipCode || customer.zip_code || customer.pin);
  if (!mobile.ok || !pin.ok) {
    const error = new Error(!mobile.ok ? mobile.message : pin.message);
    error.statusCode = 400;
    error.code = !mobile.ok ? mobile.code : pin.code;
    throw error;
  }
  customer.phoneNumber = mobile.mobile;
  customer.phone = mobile.mobile;
  customer.zipCode = pin.pin;
  customer.zip_code = pin.pin;
  return { mobile: mobile.mobile, pin: pin.pin };
}
