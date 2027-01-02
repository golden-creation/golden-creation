export function normalizeIndianMobile(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) {
    return {
      ok: false,
      mobile: "",
      message: "Enter a valid 10-digit Indian mobile number.",
    };
  }
  return { ok: true, mobile: digits, message: "" };
}

export function normalizeIndianCheckoutPin(value) {
  const pin = String(value ?? "").replace(/\D/g, "");
  if (!/^[1-9]\d{5}$/.test(pin)) {
    return { ok: false, pin: "", message: "Enter a valid 6-digit PIN code." };
  }
  return { ok: true, pin, message: "" };
}

export function checkoutContactError(customer = {}) {
  const mobile = normalizeIndianMobile(customer.phoneNumber || customer.phone);
  if (!mobile.ok) return mobile.message;
  const pin = normalizeIndianCheckoutPin(customer.zipCode || customer.zip_code || customer.pin);
  if (!pin.ok) return pin.message;
  return "";
}
