/**
 * Corporate Orders enquiry helpers.
 * Validation only — no network calls, notifications, or DB writes.
 */

function clean(value) {
  return String(value ?? "").trim();
}

export function validateCorporateEnquiryForm(form = {}) {
  const companyName = clean(form.companyName);
  const contactName = clean(form.contactName);
  const email = clean(form.email);
  const phone = clean(form.phone);
  const errors = [];

  if (!companyName) errors.push("companyName");
  if (!contactName) errors.push("contactName");
  if (!email) errors.push("email");
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("email_format");
  if (!phone) errors.push("phone");
  else if (!/^[+\d][\d\s()-]{6,}$/.test(phone)) errors.push("phone_format");

  return {
    ok: errors.length === 0,
    errors,
    message: errors.length
      ? "Company, contact name, valid email and phone are required."
      : "",
    normalized: {
      companyName,
      contactName,
      email,
      phone,
      whatsapp: clean(form.whatsapp),
      enquiryType: clean(form.enquiryType) || "Corporate Gifting",
      budgetRange: clean(form.budgetRange),
      timeline: clean(form.timeline),
      message: clean(form.message),
    },
  };
}
