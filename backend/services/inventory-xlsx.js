export function columnLetter(index) {
  let value = Number(index) || 1;
  let letter = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    value = Math.floor((value - 1) / 26);
  }
  return letter || "A";
}

export function applyPopulatedAutoFilter(sheet) {
  const lastRow = Math.max(Number(sheet.rowCount) || 1, 1);
  const lastColumn = Math.max(sheet.columns?.length || 1, 1);
  sheet.autoFilter = `A1:${columnLetter(lastColumn)}${lastRow}`;
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true };
}

export function quantityKind(value, { missing = false, verified = false } = {}) {
  if (missing || value === null || value === undefined || value === "") return "missing";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "unverified";
  if (!verified && numeric === 0) return "unverified_zero";
  if (verified && numeric === 0) return "confirmed_zero";
  if (verified) return "verified_positive";
  return "unverified";
}

export function staffStatusLabel(value) {
  const key = String(value || "").trim();
  const labels = {
    unverified_recorded_balance: "Unverified recorded balance",
    pending_staff_verification: "Pending staff verification",
    staff_review_required: "Staff review required",
    staff_reviewed_staging_only: "Staff review saved; stock not applied",
    not_applied: "Not applied to warehouse stock",
    manual_review_required: "Manual review required",
    preview_only: "Preview only",
    pending_owner_approval: "Pending owner approval",
    not_counted: "Not Counted",
    unverified: "Unverified",
    unverified_zero: "Unverified zero",
    confirmed_zero: "Verified zero",
    verified_positive: "Verified quantity",
    missing: "Missing",
  };
  return labels[key] || key.replaceAll("_", " ");
}
