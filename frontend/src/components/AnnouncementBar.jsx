import { CLOSED_GATE_ANNOUNCEMENT } from "../lib/shippingPolicyCopy.js";
import { useCheckoutShippingPolicyCopy } from "../lib/useCheckoutShippingPolicyCopy.js";

export const ANNOUNCEMENT_TEXT = CLOSED_GATE_ANNOUNCEMENT;

export default function AnnouncementBar() {
  const { announcement } = useCheckoutShippingPolicyCopy();
  return (
    <div className="announcement-bar" role="region" aria-label="Store announcement">
      <div className="announcement-track">
        <p>{announcement}</p>
        <p aria-hidden="true">{announcement}</p>
      </div>
    </div>
  );
}
