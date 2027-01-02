import React from "react";
import { availabilityLabel, productAvailability } from "../lib/availableOnRequest";

function ProductAvailabilityBadge({ product, stock, className = "" }) {
  const state = productAvailability(product, stock);
  const label = availabilityLabel(state);
  if (!label) return null;
  const tone =
    state === "available_on_request"
      ? "bg-[#FFF4CC] text-[#6B5B2A]"
      : "bg-gray-100 text-gray-600";
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tone} ${className}`}>
      {label}
    </span>
  );
}

export default ProductAvailabilityBadge;
