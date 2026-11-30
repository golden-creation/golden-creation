export const ANNOUNCEMENT_TEXT =
  "ORDERS BELOW ₹1,000 — ONLINE PAYMENT ONLY, ₹99 STANDARD DELIVERY | ₹1,000–₹3,000 — FULL COD OR ONLINE PAYMENT | ABOVE ₹3,000 — 20% ADVANCE PAYMENT AND 80% COD OR FULL ONLINE PAYMENT | FREE STANDARD DELIVERY ON ORDERS OF ₹1,000 AND ABOVE | COD AND PARTIAL COD AVAILABLE FOR APPROVED DELHI-NCR PIN CODES ONLY | PORTER AVAILABLE IN APPROVED DELHI-NCR AREAS WITH FULL ADVANCE PAYMENT, DELIVERY CHARGES EXTRA.";

export default function AnnouncementBar() {
  return (
    <div className="announcement-bar" role="region" aria-label="Store announcement">
      <div className="announcement-track">
        <p>{ANNOUNCEMENT_TEXT}</p>
        <p aria-hidden="true">{ANNOUNCEMENT_TEXT}</p>
      </div>
    </div>
  );
}
