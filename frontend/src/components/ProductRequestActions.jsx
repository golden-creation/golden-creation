import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { productPath } from "../lib/api";
import { productAvailability } from "../lib/availableOnRequest";
import ProductAvailabilityBadge from "./ProductAvailabilityBadge";
import ProductRequestModal from "./ProductRequestModal";

function ProductRequestActions({ product, className = "" }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const state = productAvailability(product);
  if (state === "in_stock") return null;

  const request = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (product?.hasVariants || Number(product?.visibleVariantCount ?? product?.visible_variant_count) > 0) {
      navigate(productPath(product));
      return;
    }
    setOpen(true);
  };

  return (
    <div className={`mt-2 flex flex-wrap items-center gap-2 ${className}`} onClick={(event) => event.stopPropagation()}>
      <ProductAvailabilityBadge product={product} />
      {state === "available_on_request" && (
        <button
          type="button"
          onClick={request}
          className="rounded-full bg-[#1B332F] px-2.5 py-1 text-[11px] font-semibold text-white"
        >
          Request Product
        </button>
      )}
      {open && <ProductRequestModal product={product} onClose={() => setOpen(false)} />}
    </div>
  );
}

export default ProductRequestActions;
