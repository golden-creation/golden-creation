import { useEffect, useState } from "react";
import { getCheckoutShippingPolicy } from "./api";
import { shippingPolicyCopy } from "./shippingPolicyCopy.js";

export function useCheckoutShippingPolicyCopy() {
  const [policyState, setPolicyState] = useState("unknown");

  useEffect(() => {
    let cancelled = false;
    getCheckoutShippingPolicy()
      .then((payload) => {
        if (!cancelled) setPolicyState(payload?.liveCheckoutShipping === true ? "live" : "closed");
      })
      .catch(() => {
        if (!cancelled) setPolicyState("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return shippingPolicyCopy({
    liveCheckoutShipping: policyState === "live",
    policyUnavailable: policyState !== "live" && policyState !== "closed",
  });
}
