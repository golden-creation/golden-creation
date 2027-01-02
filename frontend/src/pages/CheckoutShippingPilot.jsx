import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";
import { useAppStore } from "../context/AppContext";
import { formatCheckoutCurrency, getCheckoutShippingPilotPaymentPreview, getCheckoutShippingPilotQuote } from "../lib/api";

function money(value) {
  if (value == null || value === "") return "—";
  return formatCheckoutCurrency(Number(value));
}

function QuoteTable({ title, rows }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-[#E7E1CF] bg-white">
      <div className="border-b border-[#E7E1CF] px-4 py-3">
        <h2 className="text-lg font-semibold text-[#1B332F]">{title}</h2>
      </div>
      <table className="min-w-full text-left text-sm">
        <thead className="bg-[#FBF8EE] text-[#1B332F]">
          <tr>
            <th className="px-4 py-2 font-medium">Mode</th>
            <th className="px-4 py-2 font-medium">Merchandise</th>
            <th className="px-4 py-2 font-medium">Courier charge</th>
            <th className="px-4 py-2 font-medium">Customer shipping</th>
            <th className="px-4 py-2 font-medium">GC contribution</th>
            <th className="px-4 py-2 font-medium">Payable</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.mode}-${row.merchandise}-${row.simulated ? "sim" : "actual"}`} className="border-t border-[#E7E1CF]">
              <td className="px-4 py-2 capitalize">{row.mode}</td>
              <td className="px-4 py-2">{money(row.merchandise)}</td>
              <td className="px-4 py-2">{money(row.courierCharge)}</td>
              <td className="px-4 py-2">{money(row.customerShipping)}</td>
              <td className="px-4 py-2">{money(row.gcContribution)}</td>
              <td className="px-4 py-2">{money(row.checkoutPayable)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CheckoutShippingPilot() {
  const { cartItems, addresses, currentUser } = useAppStore();
  const [preview, setPreview] = useState(null);
  const [paymentPreview, setPaymentPreview] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const savedAddresses = Array.isArray(addresses) ? addresses : [];
  const selectedAddress = savedAddresses.find((address) => address.isDefault || address.isPrimary) || savedAddresses[0] || null;
  const quoteItems = useMemo(
    () => (Array.isArray(cartItems) ? cartItems : []).map((item) => ({
      productId: item.productId || item.id,
      quantity: item.quantity,
      sku: item.sku || item.variantSku || "",
      isBundle: Boolean(item.isBundle),
      itemType: item.itemType,
    })),
    [cartItems]
  );

  const runPreview = async () => {
    setLoading(true);
    setError("");
    setPreview(null);
    setPaymentPreview(null);
    try {
      if (!quoteItems.length) {
        throw new Error("Add product 4260 / SKU 17804 to the cart before requesting a private quote.");
      }
      if (!selectedAddress) {
        throw new Error("Save a delivery address before requesting a private quote.");
      }
      const customer = {
        state: selectedAddress.state || "",
        city: selectedAddress.city || "",
        zipCode: selectedAddress.postalCode || selectedAddress.zipCode || "",
        phoneNumber: selectedAddress.phone || currentUser?.phone || "",
      };
      const nextPreview = await getCheckoutShippingPilotQuote({
        items: quoteItems,
        customer,
      });
      const nextPaymentPreview = await getCheckoutShippingPilotPaymentPreview({
        items: quoteItems,
        customer,
        paymentMethod: "Full Online",
      });
      setPreview(nextPreview);
      setPaymentPreview(nextPaymentPreview);
    } catch (previewError) {
      setError(previewError.message || "Unable to prepare the private checkout shipping quote");
    } finally {
      setLoading(false);
    }
  };

  const actualRows = preview
    ? ["surface", "express"].map((mode) => ({
      mode,
      merchandise: preview.actualCart?.merchandise,
      courierCharge: preview.actualCart?.[mode]?.courierCharge,
      customerShipping: preview.actualCart?.[mode]?.customerShipping,
      gcContribution: preview.actualCart?.[mode]?.gcContribution,
      checkoutPayable: preview.actualCart?.[mode]?.checkoutPayable,
      simulated: false,
    }))
    : [];
  const simulatedRows = preview
    ? ["surface", "express"].flatMap((mode) => (preview.simulatedMerchandise?.[mode] || []).map((row) => ({
      ...row,
      mode,
    })))
    : [];

  return (
    <div className="min-h-screen bg-[#FFFcf3]">
      <Navbar />
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8">
        <div>
          <p className="text-sm uppercase tracking-[0.2em] text-[#8A7A4A]">Private quote test</p>
          <h1 className="mt-2 text-3xl font-semibold text-[#1B332F]">Checkout shipping pilot</h1>
          <p className="mt-3 max-w-3xl text-sm text-[#4B5563]">
            This page is limited to the approved test customer and product 4260 / SKU 17804.
            It shows live Surface and Express quotes for the actual cart, then a separate table of
            policy examples. Public checkout billing stays unchanged. This preview does not create
            an order or start a payment. Payment totals are calculated on the server
            and shown only for review.
          </p>
        </div>

        <div className="rounded-2xl border border-[#E7E1CF] bg-white p-4 text-sm text-[#1B332F]">
          <p>Cart lines: {quoteItems.length}</p>
          <p>
            Destination: {selectedAddress
              ? `${selectedAddress.city || ""}, ${selectedAddress.state || ""} ${selectedAddress.postalCode || selectedAddress.zipCode || ""}`.trim()
              : "No saved address"}
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={runPreview}
            disabled={loading}
            className="rounded-full bg-[#1B332F] px-5 py-2 text-sm font-medium text-white disabled:opacity-60"
          >
            {loading ? "Requesting quotes..." : "Preview Surface and Express quotes"}
          </button>
          <Link to="/cart" className="rounded-full border border-[#1B332F] px-5 py-2 text-sm font-medium text-[#1B332F]">
            Back to cart
          </Link>
        </div>

        {error ? <p className="rounded-2xl bg-[#FDECEC] px-4 py-3 text-sm text-[#9B1C1C]">{error}</p> : null}

        {preview ? (
          <>
            <QuoteTable title="Actual cart totals" rows={actualRows} />
            <p className="text-sm text-[#4B5563]">
              Closed-gate checkout for this cart would still bill {money(preview.actualCart?.closedGateShippingFee)}.
              Chargeable weight {preview.chargeableWeightGrams} g.
              {preview.packagingWeightEstimate?.underestimated ? (
                <span className="mt-2 block text-[#9B1C1C]">
                  Estimated packed weight {preview.packagingWeightEstimate.estimatedPackedWeightGrams} g is below the stored measured packed weight {preview.packagingWeightEstimate.measuredPackedWeightGrams} g. Do not enable live checkout until this underestimation is reviewed.
                </span>
              ) : null}
            </p>
            <QuoteTable title="Separate policy examples" rows={simulatedRows} />
            {paymentPreview ? (
              <div className="rounded-2xl border border-[#E7E1CF] bg-white p-4 text-sm text-[#1B332F]">
                <h2 className="text-lg font-semibold">Private payment preview</h2>
                <p className="mt-2">Quote fresh: {paymentPreview.quoteFresh ? "yes" : "no"}</p>
                <p>Quote expires at: {paymentPreview.shippingQuoteExpiresAt || "—"}</p>
                <p>Destination serviceable: {paymentPreview.destinationServiceable ? "yes" : "no"}</p>
                <p>Customer shipping: {money(paymentPreview.customerShipping)}</p>
                <p>Server total: {money(paymentPreview.totalAmount)}</p>
                <p>Razorpay payable: {money(paymentPreview.razorpay?.amountOnline)} ({paymentPreview.razorpay?.amountPaise} paise)</p>
                <p>Closed-gate checkout payable: {money(paymentPreview.closedGateCheckout?.amountOnline)}</p>
                <p className="mt-2 text-[#4B5563]">This preview does not create an order or start a payment.</p>
              </div>
            ) : null}
          </>
        ) : null}
      </main>
      <Footer />
    </div>
  );
}

export default CheckoutShippingPilot;
