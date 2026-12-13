import React from "react";
import PackagingMasterPanel from "../components/packaging/PackagingMasterPanel";
import PackagingReadinessPanel from "../components/packaging/PackagingReadinessPanel";
import { getStoredAdmin } from "../lib/api";
import { canAccessPackagingMasterPage, isPackagingVerifyOnlyUi } from "../lib/packagingMasterUi";

/**
 * Dedicated Packaging Master route (Step 353B-1).
 * Accessible with shipping manage OR packaging_verify.
 * Verify-only staff do not get Delhivery booking/shipping tools on /delhivery.
 */
export default function PackagingMaster() {
  const admin = getStoredAdmin() || {};
  const verifyOnly = isPackagingVerifyOnlyUi(admin);

  if (!canAccessPackagingMasterPage(admin)) {
    return (
      <div className="space-y-3 p-4 md:p-6">
        <h1 className="text-2xl font-semibold">Packaging Master</h1>
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          You need shipping permission or explicit packaging_verify to open this page.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Packaging Master</h1>
        <p className="text-sm text-gray-500">
          {verifyOnly
            ? "Verification workspace. Measurement edits, eligibility and Delhivery tools stay unavailable without shipping manage permission."
            : "Verified outer box measurements for checkout quotes. Manual selection only — Delhivery booking stays on the Delhivery page."}
        </p>
      </div>
      <PackagingReadinessPanel admin={admin} />
      <PackagingMasterPanel admin={admin} mode={verifyOnly ? "verify" : "full"} />
    </div>
  );
}
