import React, { useState } from "react";
import { submitProductRequest } from "../lib/api";

function ProductRequestModal({ product, variant, onClose }) {
  const [form, setForm] = useState({
    customerName: "",
    mobile: "",
    email: "",
    quantity: "1",
    remarks: "",
    companyWebsite: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState("");

  const sku = variant?.sku || product?.sku || "";
  const update = (field, value) => setForm((current) => ({ ...current, [field]: value }));

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const response = await submitProductRequest({
        productId: product.id,
        variantId: variant?.id || null,
        customerName: form.customerName,
        mobile: form.mobile,
        email: form.email,
        quantity: Number(form.quantity),
        remarks: form.remarks,
        companyWebsite: form.companyWebsite,
      });
      setConfirmation(response.message || "Your request has been received.");
    } catch (submitError) {
      setError(submitError.message || "Unable to submit request");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1200] flex items-end justify-center bg-black/40 p-4 sm:items-center">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#1B332F]">Request Product</h2>
            <p className="mt-1 text-sm text-gray-500">
              Staff will confirm availability. This request is not a reservation or order.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-sm text-gray-500">Close</button>
        </div>

        {confirmation ? (
          <div className="mt-4 rounded-xl bg-[#93c57287] p-4 text-sm text-[#1B332F]">{confirmation}</div>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-3">
            <label className="block text-sm">
              Product
              <input value={product?.name || ""} readOnly className="mt-1 w-full rounded-lg border bg-gray-50 px-3 py-2" />
            </label>
            <label className="block text-sm">
              SKU
              <input value={sku} readOnly className="mt-1 w-full rounded-lg border bg-gray-50 px-3 py-2" />
            </label>
            {variant?.optionSummary && (
              <label className="block text-sm">
                Variant
                <input value={variant.optionSummary} readOnly className="mt-1 w-full rounded-lg border bg-gray-50 px-3 py-2" />
              </label>
            )}
            <label className="block text-sm">
              Name
              <input required value={form.customerName} onChange={(event) => update("customerName", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            </label>
            <label className="block text-sm">
              Mobile
              <input required value={form.mobile} onChange={(event) => update("mobile", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            </label>
            <label className="block text-sm">
              Email
              <input required type="email" value={form.email} onChange={(event) => update("email", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            </label>
            <label className="block text-sm">
              Required quantity
              <input required type="number" min="1" max="999" value={form.quantity} onChange={(event) => update("quantity", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            </label>
            <label className="block text-sm">
              Remarks (optional)
              <textarea value={form.remarks} onChange={(event) => update("remarks", event.target.value)} className="mt-1 h-24 w-full rounded-lg border p-3" />
            </label>
            <input
              tabIndex={-1}
              autoComplete="off"
              value={form.companyWebsite}
              onChange={(event) => update("companyWebsite", event.target.value)}
              className="hidden"
              aria-hidden="true"
            />
            {error && <p className="text-sm text-red-600">{error}</p>}
            <button disabled={saving} className="w-full rounded-lg bg-[#1B332F] px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
              {saving ? "Submitting..." : "Submit Request"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export default ProductRequestModal;
