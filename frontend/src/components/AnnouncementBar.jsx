import { CLOSED_GATE_ANNOUNCEMENT } from "../lib/shippingPolicyCopy.js";

export const ANNOUNCEMENT_TEXT = CLOSED_GATE_ANNOUNCEMENT;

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
