import { useEffect, useState } from "react";
import { getCheckoutShippingPolicy } from "./api";
import { shippingPolicyCopy } from "./shippingPolicyCopy.js";

export function useCheckoutShippingPolicyCopy() {
  const [liveCheckoutShipping, setLiveCheckoutShipping] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getCheckoutShippingPolicy()
      .then((payload) => {
        if (!cancelled) setLiveCheckoutShipping(payload?.liveCheckoutShipping === true);
      })
      .catch(() => {
        if (!cancelled) setLiveCheckoutShipping(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return shippingPolicyCopy({ liveCheckoutShipping });
}
