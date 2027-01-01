import React, { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  bookDelhiveryShipment,
  bookMockDelhiveryShipment,
  downloadDelhiveryLabel,
  openOfficialLabelBlob,
  getAdminOrderDetail,
  getDelhiveryStatus,
  getDelhiveryTracking,
  getOrderPacking,
  listDelhiveryShipments,
  markOrderCodCollected,
  previewDelhiveryBooking,
  saveOrderPacking,
  savePorterBooking,
  updateAdminShipment,
} from "../lib/adminApi";
import { formatQuantity } from "../lib/formatQuantity";
import { carrierResolutionAvailable, nextStatusOptions } from "../lib/orderCancellation";
import CancelOrderDialog from "../components/CancelOrderDialog";

function OrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [order, setOrder] = useState(null);
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [tracking, setTracking] = useState({ trackingUrl: "", logisticsProvider: "" });
  const [porterReference, setPorterReference] = useState("");
  const [porterStatus, setPorterStatus] = useState("Not booked");
  const [dispatchPrompt, setDispatchPrompt] = useState(false);
  const [cancelPrompt, setCancelPrompt] = useState(null);
  const [packing, setPacking] = useState({ packedWeightGrams: "", lengthCm: "", widthCm: "", heightCm: "" });
  const [packingFrozen, setPackingFrozen] = useState(false);
  const [packingLockMessage, setPackingLockMessage] = useState("");
  const [deliveryBusy, setDeliveryBusy] = useState("");
  const [deliveryState, setDeliveryState] = useState("");
  const [shipment, setShipment] = useState(null);
  const [bookingPreview, setBookingPreview] = useState(null);
  const [trackingView, setTrackingView] = useState(null);
  const [shippingMode, setShippingMode] = useState("surface");
  const [bookingExecutionEnabled, setBookingExecutionEnabled] = useState(false);
  const [singleOrderBookingEnabled, setSingleOrderBookingEnabled] = useState(false);
  const [allEligibleOrdersBookingEnabled, setAllEligibleOrdersBookingEnabled] = useState(false);
  const [authorizedBookingOrderNumber, setAuthorizedBookingOrderNumber] = useState("");
  const [blockedBookingOrderNumbers, setBlockedBookingOrderNumbers] = useState([]);
  const [productionBookingPathOpen, setProductionBookingPathOpen] = useState(false);
  const [labelExecutionEnabled, setLabelExecutionEnabled] = useState(false);
  const [trackingExecutionEnabled, setTrackingExecutionEnabled] = useState(false);
  const [mockControlsVisible, setMockControlsVisible] = useState(false);

  useEffect(() => {
    setBookingPreview(null);
  }, [shippingMode, packing.packedWeightGrams, packing.lengthCm, packing.widthCm, packing.heightCm, order?.zip_code, order?.payment_method, order?.payment_status, order?.cod_due, order?.shipping_fee]);

  useEffect(() => {
    let cancelled = false;

    async function loadOrder() {
      try {
        setLoading(true);
        const payload = await getAdminOrderDetail(id);

        if (!cancelled) {
          setOrder(payload.order);
          setItems(payload.items || []);
          setTracking({ trackingUrl: payload.order?.tracking_url || "", logisticsProvider: payload.order?.logistics_provider || "" });
          setPorterReference(payload.order?.porter_booking_reference || "");
          setPorterStatus(payload.order?.porter_status || "Not booked");
          try {
            const packed = await getOrderPacking(id);
            if (!cancelled) {
              setPackingFrozen(packed.packingFrozen === true);
              setPackingLockMessage(packed.packingLockMessage || "");
              if (packed.packing) {
                setPacking({
                  packedWeightGrams: packed.packing.packedWeightGrams == null ? "" : String(packed.packing.packedWeightGrams),
                  lengthCm: packed.packing.lengthCm == null ? "" : String(packed.packing.lengthCm),
                  widthCm: packed.packing.widthCm == null ? "" : String(packed.packing.widthCm),
                  heightCm: packed.packing.heightCm == null ? "" : String(packed.packing.heightCm),
                });
              } else {
                setPacking({ packedWeightGrams: "", lengthCm: "", widthCm: "", heightCm: "" });
              }
            }
            if (!cancelled && payload.order?.order_number) {
              const listed = await listDelhiveryShipments({ q: payload.order.order_number });
              const match = (listed.rows || []).find((row) => row.orderNumber === payload.order.order_number);
              if (match) setShipment(match);
            }
            try {
              const deliveryStatus = await getDelhiveryStatus();
              if (!cancelled) {
                setBookingExecutionEnabled(deliveryStatus?.bookingExecutionEnabled === true);
                setSingleOrderBookingEnabled(deliveryStatus?.singleOrderBookingEnabled === true);
                setAllEligibleOrdersBookingEnabled(deliveryStatus?.allEligibleOrdersBookingEnabled === true);
                setAuthorizedBookingOrderNumber(String(deliveryStatus?.authorizedBookingOrderNumber || ""));
                setBlockedBookingOrderNumbers(Array.isArray(deliveryStatus?.blockedBookingOrderNumbers) ? deliveryStatus.blockedBookingOrderNumbers.map(String) : []);
                setProductionBookingPathOpen(deliveryStatus?.productionBookingPathOpen === true);
                setLabelExecutionEnabled(deliveryStatus?.labelExecutionEnabled === true);
                setTrackingExecutionEnabled(deliveryStatus?.trackingExecutionEnabled === true);
                setMockControlsVisible(deliveryStatus?.mockControlsVisible === true);
              }
            } catch {
              if (!cancelled) setLabelExecutionEnabled(false);
            }
          } catch {
            // Packing storage is unavailable until the shipment table exists.
            // Do not keep another order's measurements after a failed load.
            if (!cancelled) {
              setPacking({ packedWeightGrams: "", lengthCm: "", widthCm: "", heightCm: "" });
              setPackingFrozen(false);
              setPackingLockMessage("");
            }
          }
        }
      } catch (error) {
        if (!cancelled) {
          setMessage(error.message || "Unable to load order");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadOrder();

    return () => {
      cancelled = true;
    };
  }, [id]);

  async function openOfficialLabel(shipmentId, size, action) {
    if (labelExecutionEnabled !== true) throw Object.assign(new Error("Provider label execution is disabled."), { code: "LABEL_EXECUTION_DISABLED" });
    const result = await downloadDelhiveryLabel(shipmentId, { size, action });
    openOfficialLabelBlob(result, { id: shipmentId, size, action });
  }

  const changeStatus = async (status, extra = {}) => {
    if (status === "Dispatched" && !extra.fulfillmentStockSource && !order?.physical_stock_deducted_at) {
      setDispatchPrompt(true);
      return;
    }

    if (status === "Cancelled") {
      setCancelPrompt({ resolution: "" });
      return;
    }

    try {
      const response = await updateAdminShipment(id, { status, ...tracking, ...extra });
      setOrder((current) => ({
        ...current,
        order_status: status,
        fulfillment_stock_source: extra.fulfillmentStockSource || current.fulfillment_stock_source,
      }));
      setMessage(response.message || `Order moved to ${status}`);
    } catch (error) {
      setMessage(error.message || "Unable to update status");
    }
  };

  const confirmCancellation = async (reason) => {
    const prompt = cancelPrompt;
    setCancelPrompt(null);
    try {
      const response = await updateAdminShipment(id, {
        status: "Cancelled",
        reason,
        resolution: prompt?.resolution || undefined,
        ...tracking,
      });
      setOrder((current) => ({ ...current, order_status: "Cancelled" }));
      setMessage(response.message || "Order cancelled");
    } catch (error) {
      setMessage(error.message || "Unable to cancel order");
    }
  };

  const confirmDispatch = async (source) => {
    setDispatchPrompt(false);
    await changeStatus("Dispatched", { fulfillmentStockSource: source });
  };

  const collectCod = async () => {
    if (!window.confirm(`Mark Rs. ${Number(order.cod_due || 0).toLocaleString("en-IN")} as collected?`)) return;
    try {
      await markOrderCodCollected(id);
      setOrder((current) => ({
        ...current,
        amount_paid: current.total_amount,
        cod_due: 0,
        payment_status: "Paid",
      }));
      setMessage("COD balance marked as collected.");
    } catch (error) {
      setMessage(error.message || "Unable to collect COD balance");
    }
  };

  if (loading) {
    return <div className="p-6 text-sm text-gray-500">Loading order detail...</div>;
  }

  if (!order) {
    return <div className="p-6 text-sm text-gray-500">{message || "Order not found."}</div>;
  }

  const officialLabelReason = labelExecutionEnabled !== true
    ? "Official label execution is disabled. Thermal 4R and A4 download, preview, print, and reprint stay unavailable."
    : String(shipment?.awbNumber || "").startsWith("MOCK-")
      ? "A mock AWB cannot use the official Delhivery label path."
      : shipment?.bookingStatus !== "booked"
        ? "A confirmed booking with a persisted real AWB is required."
        : "";
  const trackingReason = trackingExecutionEnabled === true
    ? ""
    : "Provider tracking execution is disabled. Stored status can be viewed without a provider refresh.";
  const orderNumberText = String(order?.order_number || "");
  const orderBookingBlocked = blockedBookingOrderNumbers.includes(orderNumberText);
  const orderBookingAuthorized = bookingExecutionEnabled === true
    && productionBookingPathOpen === true
    && !orderBookingBlocked
    && (
      allEligibleOrdersBookingEnabled === true
        ? Boolean(orderNumberText)
        : (singleOrderBookingEnabled === true && orderNumberText === authorizedBookingOrderNumber)
    );

  return (
    <div className="min-h-screen bg-[#F8F6F2] p-4 md:p-6">
      <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="text-xs text-gray-500">ORDER DETAIL</p>
          <h1 className="text-2xl font-semibold">{order.sequential_order_no ? String(order.sequential_order_no).padStart(2, "0") : order.order_number}</h1>
          <p className="text-sm text-gray-500">Order number {order.order_number}</p>
          <p className="text-sm text-gray-500">
            {new Date(order.created_at).toLocaleString("en-IN")}
          </p>
        </div>
        <div className="flex gap-3">
          <button onClick={() => navigate("/orders")} className="rounded-lg bg-white px-4 py-2 text-sm shadow">
            Back
          </button>
          <button
            type="button"
            onClick={() => navigate(`/orders/${id}/print?doc=order-sheet`)}
            className="rounded-lg bg-[#1B332F] px-4 py-2 text-sm text-white shadow"
          >
            Print Order
          </button>
          <select
            value={order.order_status}
            onChange={(event) => changeStatus(event.target.value)}
            className="rounded-lg border bg-white px-3 py-2 text-sm shadow"
          >
            {nextStatusOptions(order.order_status).map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </div>
      </div>

      {message && (
        <div className="mb-4 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-sm text-orange-700">
          {message}
        </div>
      )}
      {carrierResolutionAvailable(order.order_status) && (
        <div className="mb-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => setCancelPrompt({ resolution: "carrier_intercepted" })} className="rounded-lg bg-white px-3 py-2 text-sm shadow">Carrier intercepted</button>
          <button type="button" onClick={() => setCancelPrompt({ resolution: "return_received" })} className="rounded-lg bg-white px-3 py-2 text-sm shadow">Return received</button>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <section className="rounded-xl bg-white p-5 shadow">
          <h2 className="text-lg font-semibold">Order Items</h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b text-left text-gray-500">
                <tr>
                  <th className="p-3">Product</th>
                  <th>SKU</th>
                  <th>Qty</th>
                  <th>Price</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b">
                    <td className="p-3 font-medium">
                      <p>{item.product_name}</p>
                      {item.item_type === "Bundle" && (
                        <p className="mt-1 text-xs font-normal text-[#8A541E]">
                          Bundle order{item.bundle_name ? `: ${item.bundle_name}` : ""}
                        </p>
                      )}
                    </td>
                    <td>{item.sku || "-"}</td>
                    <td>{formatQuantity(item.quantity) || "0"}</td>
                    <td>Rs. {Number(item.price || 0).toLocaleString("en-IN")}</td>
                    <td>Rs. {Number(item.line_total || 0).toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <aside className="space-y-6">
          <section className="rounded-xl bg-white p-5 shadow">
            <h2 className="text-lg font-semibold">Shipment Tracking</h2>
            <div className="mt-4 space-y-3 text-sm">
              <input value={tracking.logisticsProvider} onChange={(event) => setTracking({ ...tracking, logisticsProvider: event.target.value })} placeholder="Logistics provider" className="w-full rounded border px-3 py-2" />
              <input value={tracking.trackingUrl} onChange={(event) => setTracking({ ...tracking, trackingUrl: event.target.value })} placeholder="Tracking URL" className="w-full rounded border px-3 py-2" />
              <button onClick={() => changeStatus(order.order_status)} className="rounded bg-black px-3 py-2 text-xs text-white">Save tracking</button>
            </div>
          </section>
          {order.delivery_method === "Porter" && (
            <section className="rounded-xl bg-white p-5 shadow">
              <h2 className="text-lg font-semibold">Porter booking</h2>
              <p className="mt-1 text-xs text-gray-500">Manual booking only. Saving a reference does not change the order amount or collect payment.</p>
              <div className="mt-4 space-y-3 text-sm">
                <input value={porterReference} onChange={(event) => setPorterReference(event.target.value)} placeholder="Porter booking reference" className="w-full rounded border px-3 py-2" />
                <select value={porterStatus} onChange={(event) => setPorterStatus(event.target.value)} className="w-full rounded border px-3 py-2">
                  {["Not booked", "Booked", "Picked up", "Delivered", "Cancelled"].map((status) => <option key={status}>{status}</option>)}
                </select>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const response = await savePorterBooking(id, { porter_booking_reference: porterReference, porter_status: porterStatus });
                      setOrder((current) => ({ ...current, porter_booking_reference: porterReference, porter_status: porterStatus, logistics_provider: "Porter" }));
                      setMessage(response.message || "Porter booking saved");
                    } catch (error) {
                      setMessage(error.message || "Unable to save Porter booking");
                    }
                  }}
                  className="rounded bg-black px-3 py-2 text-xs text-white"
                >
                  Save Porter booking
                </button>
              </div>
            </section>
          )}
          <section className="rounded-xl bg-white p-5 shadow">
            <h2 className="text-lg font-semibold">Customer</h2>
            <div className="mt-4 space-y-3 text-sm">
              <Detail label="Name" value={order.customer_name || "Guest Customer"} />
              <Detail label="Email" value={order.customer_email || "-"} />
              <Detail label="Phone" value={order.customer_phone || "-"} />
              <Detail
                label="Address"
                value={[order.street_address, order.city, order.state, order.zip_code]
                  .filter(Boolean)
                  .join(", ") || "-"}
              />
            </div>
          </section>

          <section className="rounded-xl bg-white p-5 shadow">
            <h2 className="text-lg font-semibold">Payment Summary</h2>
            <div className="mt-4 space-y-2 text-sm">
              <Row label="Subtotal" value={order.subtotal} />
              <Detail label="State" value={order.state || "Unavailable"} />
              <Detail label="PIN" value={order.zip_code || "Unavailable"} />
              <Detail label="Shipping mode" value={order.shipping_mode ?? "Unavailable"} />
              <Row label="Estimated courier charge" value={order.estimated_courier_charge ?? "Unavailable"} />
              <Row label="Golden Creation contribution" value={order.shipping_contribution ?? "Unavailable"} />
              <Row label="Shipping coupon" value={order.shipping_coupon_discount ?? "Unavailable"} />
              <Row label="Customer shipping collected" value={order.shipping_fee ?? "Unavailable"} />
              <Row label="Contribution threshold" value={order.shipping_threshold ?? "Unavailable"} />
              <Row label="Contribution cap" value={order.shipping_cap ?? "Unavailable"} />
              <Row
                label={Number(order.tax_amount || 0) > 0 ? "Additional GST" : "GST"}
                value={Number(order.tax_amount || 0) > 0 ? order.tax_amount : "Inclusive in product prices"}
              />
              <div className="border-t pt-2">
                <Row label="Total" value={order.total_amount} strong />
              </div>
              <Row label="Online / collected" value={order.amount_paid} />
              <Row label="COD due" value={order.cod_due} strong={Number(order.cod_due) > 0} />
              <Detail label="Payment Method" value={order.payment_method || "-"} />
              <Detail label="Payment Status" value={order.payment_status === "COD Due" ? "Unpaid — collect on delivery" : (order.payment_status || "Pending")} />
              <Detail label="Delivery" value={order.delivery_method === "Porter" ? "Local Delivery via Porter — At Buyer's Cost" : "Standard"} />
              {order.partial_advance_percent ? <Detail label="Advance locked at order" value={`${order.partial_advance_percent}%`} /> : null}
              {Number(order.cod_due || 0) > 0 && <button onClick={collectCod} className="mt-3 w-full rounded bg-[#A68B5B] px-3 py-2 text-sm text-white">Mark COD collected</button>}
            </div>
          </section>

          <section className="rounded-xl bg-white p-5 shadow">
            <h2 className="text-lg font-semibold">Shipment Packing Details</h2>
            <p className="mt-1 text-xs text-gray-500">Enter the actual packed weight, length, width and height after physically packing the order. These do not change the product master and do not book a shipment.</p>
            {packingFrozen ? <p className="mt-2 text-xs text-amber-800">{packingLockMessage || "Packing is read-only after an active booking."}</p> : null}
            <div className="mt-4 grid gap-3">
              <label className="text-xs text-gray-500">Packed weight (grams)<input disabled={packingFrozen} value={packing.packedWeightGrams} onChange={(event) => setPacking({ ...packing, packedWeightGrams: event.target.value })} placeholder="Actual packed weight (grams)" className="mt-1 w-full rounded border px-3 py-2 text-sm" /></label>
              <label className="text-xs text-gray-500">Length (cm)<input disabled={packingFrozen} value={packing.lengthCm} onChange={(event) => setPacking({ ...packing, lengthCm: event.target.value })} placeholder="Parcel length (cm)" className="mt-1 w-full rounded border px-3 py-2 text-sm" /></label>
              <label className="text-xs text-gray-500">Width (cm)<input disabled={packingFrozen} value={packing.widthCm} onChange={(event) => setPacking({ ...packing, widthCm: event.target.value })} placeholder="Parcel width (cm)" className="mt-1 w-full rounded border px-3 py-2 text-sm" /></label>
              <label className="text-xs text-gray-500">Height (cm)<input disabled={packingFrozen} value={packing.heightCm} onChange={(event) => setPacking({ ...packing, heightCm: event.target.value })} placeholder="Parcel height (cm)" className="mt-1 w-full rounded border px-3 py-2 text-sm" /></label>
              <button type="button" disabled={packingFrozen || Boolean(deliveryBusy)} onClick={async () => {
                try {
                  const saved = await saveOrderPacking(id, packing);
                  setPacking({
                    packedWeightGrams: saved.packing.packedWeightGrams,
                    lengthCm: saved.packing.lengthCm,
                    widthCm: saved.packing.widthCm,
                    heightCm: saved.packing.heightCm,
                  });
                  setPackingFrozen(saved.packingFrozen === true);
                  setMessage("Packing details saved. No shipment or AWB was created.");
                } catch (error) {
                  setMessage(error.message || "Unable to save packing details");
                }
              }} className="rounded bg-[#A68B5B] px-3 py-2 text-sm text-white disabled:opacity-50">Save packing details</button>
            </div>
          </section>

          <section className="rounded-xl bg-white p-5 shadow">
            <h2 className="text-lg font-semibold">Delivery workflow</h2>
            <p className="mt-1 text-xs text-gray-500">Save packing, review serviceability and shipping charges, book the shipment, generate the AWB, print the shipping label, then track the shipment. {allEligibleOrdersBookingEnabled ? "Real booking is enabled for eligible genuine customer orders only." : productionBookingPathOpen ? `Real booking is currently restricted to order number ${authorizedBookingOrderNumber || "108"}.` : "Controlled production booking is currently closed."}{orderBookingBlocked ? " Order 106 booking is temporarily blocked until genuine packing is verified." : ""}</p>
            <div className="mt-3 space-y-2 text-sm">
              <Detail label="Payment" value={order.payment_method || "-"} />
              <Detail label="Payment status" value={order.payment_status || "Pending"} />
              <Detail label="Outstanding COD" value={order.cod_due ?? 0} />
              <Detail label="Packed weight" value={packing.packedWeightGrams ? `${packing.packedWeightGrams} g` : "Not saved"} />
              <Detail label="Dimensions" value={packing.lengthCm ? `${packing.lengthCm} x ${packing.widthCm} x ${packing.heightCm} cm` : "Not saved"} />
              <Detail label="Pickup location" value={shipment?.pickupLocation || "Configured at booking"} />
              <Detail label="Customer shipping collected" value={order.shipping_fee ?? "Unavailable"} />
              <label className="block text-xs text-gray-500">Shipping mode
                <select className="mt-1 w-full rounded border px-3 py-2 text-sm" value={shippingMode} onChange={(event) => setShippingMode(event.target.value)}>
                  <option value="surface">Surface</option>
                  <option value="express">Express</option>
                </select>
              </label>
            </div>
            {deliveryBusy ? <p className="mt-2 text-xs text-gray-500">Action in progress. Repeated submission is blocked.</p> : null}
            {deliveryState ? <p className="mt-2 text-xs">{deliveryState}</p> : null}
            <div className="mt-3 grid gap-2">
              <button type="button" disabled={Boolean(deliveryBusy)} className="rounded border px-3 py-2 text-sm" onClick={async () => {
                setDeliveryBusy("preview");
                try {
                  const preview = await previewDelhiveryBooking(order.order_number, { parcel: "1", mode: shippingMode, weightGrams: packing.packedWeightGrams, lengthCm: packing.lengthCm, widthCm: packing.widthCm, heightCm: packing.heightCm });
                  setBookingPreview({
                    ...preview,
                    reviewFingerprint: [order.order_number, order.zip_code, order.payment_method, order.payment_status, order.cod_due, order.shipping_fee, shippingMode, packing.packedWeightGrams, packing.lengthCm, packing.widthCm, packing.heightCm].join("|"),
                  });
                  setDeliveryState(preview.reviewComplete ? "Shipping review complete. Booking is not confirmed." : (preview.reviewMessage || preview.reviewError || "Shipping review failed."));
                } catch (error) {
                  setBookingPreview(null);
                  setDeliveryState(error.message || "Shipping review failed.");
                } finally {
                  setDeliveryBusy("");
                }
              }}>Review shipping charges</button>
              {mockControlsVisible ? <button type="button" disabled={Boolean(deliveryBusy) || packingFrozen} className="rounded bg-black px-3 py-2 text-sm text-white disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("book");
                try {
                  const booked = await bookMockDelhiveryShipment(order.order_number, shippingMode);
                  if (booked.bookingStatus !== "booked" || !String(booked.awbNumber || "").startsWith("MOCK-")) {
                    setDeliveryState(booked.code || booked.message || "Booking was not confirmed.");
                    return;
                  }
                  setShipment({ ...booked, orderNumber: order.order_number, awbNumber: booked.awbNumber, bookingStatus: booked.bookingStatus });
                  setPackingFrozen(true);
                  setPackingLockMessage("Packing is read-only after an active booking.");
                  setDeliveryState(`TEST ONLY. Mock booking confirmed. AWB ${booked.awbNumber}.`);
                } catch (error) {
                  setDeliveryState(error.message || "Mock booking failed.");
                } finally {
                  setDeliveryBusy("");
                }
              }}>Book mock shipment</button> : null}
              <button type="button" title={orderBookingBlocked ? "Order 106 booking is temporarily blocked until genuine packing is verified." : orderBookingAuthorized ? (allEligibleOrdersBookingEnabled ? "Books this eligible genuine customer order after server validation." : "Books only the one authorized production order.") : "Controlled production booking is unavailable for this order."} disabled={Boolean(deliveryBusy) || !orderBookingAuthorized || !shippingMode || packingFrozen} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("live-book");
                try {
                  const booked = await bookDelhiveryShipment(order.order_number, shippingMode);
                  if (booked.bookingStatus !== "booked" || !booked.awbNumber || String(booked.awbNumber).startsWith("MOCK-")) {
                    setDeliveryState(booked.code || booked.message || "Booking was not confirmed.");
                    return;
                  }
                  setShipment({
                    ...booked,
                    id: booked.shipmentId || booked.id,
                    shipmentId: booked.shipmentId || booked.id,
                    orderNumber: booked.orderNumber || order.order_number,
                    awbNumber: booked.awbNumber,
                    bookingStatus: booked.bookingStatus,
                  });
                  setPackingFrozen(true);
                  setPackingLockMessage("Packing is read-only after an active booking.");
                  setDeliveryState(`Booking confirmed. AWB ${booked.awbNumber}.`);
                } catch (error) {
                  setDeliveryState(error.message || "Controlled booking failed.");
                } finally {
                  setDeliveryBusy("");
                }
              }}>Book shipment</button>
              {mockControlsVisible ? <button type="button" disabled={Boolean(deliveryBusy) || !String(shipment?.awbNumber || "").startsWith("MOCK-")} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("label");
                try {
                  const label = await downloadDelhiveryLabel(shipment.id);
                  if (label.kind !== "pdf" || label.mock !== true) throw new Error(label.code || "LABEL_UNAVAILABLE");
                  const url = URL.createObjectURL(label.blob);
                  window.open(url, "_blank", "noopener");
                  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
                  setDeliveryState("TEST ONLY label opened for print preview. This is not a Delhivery label.");
                } catch (error) {
                  setDeliveryState(error.message || "Label unavailable.");
                } finally {
                  setDeliveryBusy("");
                }
              }}>Open TEST ONLY label</button> : null}
              <button type="button" disabled={Boolean(deliveryBusy) || labelExecutionEnabled !== true || shipment?.bookingStatus !== "booked" || String(shipment?.awbNumber || "").startsWith("MOCK-") || !shipment?.id} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("official-download");
                try {
                  await openOfficialLabel(shipment.id, "A4", "download");
                  setDeliveryState("Official Delhivery PDF label downloaded from the authenticated admin endpoint.");
                } catch (error) {
                  setDeliveryState(error.code ? `${error.code}: ${error.message || "Label unavailable."}` : (error.message || "Label unavailable."));
                } finally {
                  setDeliveryBusy("");
                }
              }}>Download Shipping Label – PDF</button>
              <button type="button" title={officialLabelReason} disabled={Boolean(deliveryBusy) || labelExecutionEnabled !== true || shipment?.bookingStatus !== "booked" || String(shipment?.awbNumber || "").startsWith("MOCK-") || !shipment?.id} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("official-thermal");
                try {
                  await openOfficialLabel(shipment.id, "4R", "print");
                  setDeliveryState("Official Delhivery thermal PDF opened for print. No new AWB was created.");
                } catch (error) {
                  setDeliveryState(error.code ? `${error.code}: ${error.message || "Label unavailable."}` : (error.message || "Label unavailable."));
                } finally {
                  setDeliveryBusy("");
                }
              }}>Print Thermal Label – 4x6</button>
              <button type="button" disabled={Boolean(deliveryBusy) || labelExecutionEnabled !== true || shipment?.bookingStatus !== "booked" || String(shipment?.awbNumber || "").startsWith("MOCK-") || !shipment?.id} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("official-a4");
                try {
                  await openOfficialLabel(shipment.id, "A4", "print");
                  setDeliveryState("Official Delhivery A4 PDF opened for print. No new AWB was created.");
                } catch (error) {
                  setDeliveryState(error.code ? `${error.code}: ${error.message || "Label unavailable."}` : (error.message || "Label unavailable."));
                } finally {
                  setDeliveryBusy("");
                }
              }}>Print A4 Label</button>
              <button type="button" title={officialLabelReason} disabled={Boolean(deliveryBusy) || labelExecutionEnabled !== true || shipment?.bookingStatus !== "booked" || String(shipment?.awbNumber || "").startsWith("MOCK-") || !shipment?.id} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("official-reprint");
                try {
                  await openOfficialLabel(shipment.id, "4R", "reprint");
                  setDeliveryState("Official Delhivery PDF label reopened. No new AWB was created.");
                } catch (error) {
                  setDeliveryState(error.code ? `${error.code}: ${error.message || "Label unavailable."}` : (error.message || "Label unavailable."));
                } finally {
                  setDeliveryBusy("");
                }
              }}>Reprint Shipping Label</button>
              <button type="button" disabled={Boolean(deliveryBusy) || !shipment?.id} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("track");
                try {
                  const next = await getDelhiveryTracking(shipment.id);
                  setTrackingView({ ...next, liveFetch: false });
                  setDeliveryState(next.mock ? "TEST ONLY mock tracking." : (next.message || "Stored tracking loaded."));
                } catch (error) {
                  setDeliveryState(error.message || "Tracking unavailable.");
                } finally {
                  setDeliveryBusy("");
                }
              }}>View stored tracking</button>
              <button type="button" disabled={Boolean(deliveryBusy) || !shipment?.id || !shipment?.awbNumber || String(shipment.awbNumber).startsWith("MOCK-")} className="rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={async () => {
                setDeliveryBusy("live-track");
                try {
                  const next = await getDelhiveryTracking(shipment.id, { live: true });
                  setTrackingView({ ...next, liveFetch: true, mock: false });
                  setDeliveryState(next.message || `Live tracking fetched for AWB ${next.awb || shipment.awbNumber}.`);
                } catch (error) {
                  setDeliveryState(error.message || "Live tracking unavailable.");
                } finally {
                  setDeliveryBusy("");
                }
              }}>Fetch Live Tracking</button>
            </div>
            {bookingPreview ? (
              <div className="mt-3 space-y-1 text-xs">
                <p>Shipping review</p>
                <p>Origin PIN {bookingPreview.originPin || "Unavailable"}</p>
                <p>Destination PIN {bookingPreview.destinationPin || "Unavailable"}</p>
                <p>PIN serviceability {bookingPreview.serviceability || "Unavailable"}</p>
                <p>Payment eligibility {bookingPreview.paymentMode === "cod" ? (bookingPreview.codEligible ? "COD eligible" : "COD not eligible") : (bookingPreview.prepaidEligible ? "Prepaid eligible" : "Prepaid not eligible")}</p>
                <p>Shipping mode {bookingPreview.shippingMode || "Unavailable"}</p>
                <p>Actual packed weight {bookingPreview.actualPackedWeightGrams ?? "Unavailable"} g</p>
                <p>Volumetric weight {bookingPreview.volumetricWeightGrams ?? "Unavailable"} g</p>
                <p>Chargeable weight {bookingPreview.chargeableWeightGrams ?? "Unavailable"} g</p>
                <p>Estimated Delhivery courier charge {typeof bookingPreview.estimatedCourierCharge === "number" ? `INR ${bookingPreview.estimatedCourierCharge}` : "Unavailable"}</p>
                <p>GST {typeof bookingPreview.gst === "number" ? `INR ${bookingPreview.gst}` : "Unavailable"}</p>
                <p>Customer shipping collected {typeof bookingPreview.customerShippingCollected === "number" ? `INR ${bookingPreview.customerShippingCollected}` : "Unavailable"}</p>
                <p>Estimated Golden Creation shipping expense {typeof bookingPreview.estimatedShippingExpense === "number" ? `INR ${bookingPreview.estimatedShippingExpense}` : "Unavailable"}</p>
                <p>Final billed courier expense Unavailable</p>
                <p>Quote time {bookingPreview.quotedAt || "Unavailable"}</p>
                <p>Booking readiness {bookingPreview.bookingReadiness || "blocked"}</p>
                {(bookingPreview.blockingReasons || []).map((reason) => <p key={reason}>{reason}</p>)}
                {bookingPreview.reviewError ? <p>{bookingPreview.reviewError}</p> : null}
                <p>This estimated courier charge is separate from the final billed courier expense. Booking is not authorized.</p>
              </div>
            ) : null}
            {orderBookingAuthorized ? null : <p className="mt-2 text-xs">{orderBookingBlocked ? "Book shipment is unavailable. Order 106 booking is temporarily blocked until genuine packing is verified and separate owner approval is received." : productionBookingPathOpen ? `Book shipment is unavailable for this order. Real booking is restricted to order number ${authorizedBookingOrderNumber || "108"}.` : "Book shipment is unavailable. Controlled production booking is currently closed."}</p>}
            {shipment ? <p className="mt-2 text-xs">Shipment {shipment.bookingStatus || "unavailable"}. AWB {shipment.awbNumber || "none"}. {String(shipment.awbNumber || "").startsWith("MOCK-") ? "TEST ONLY mock shipment." : "Stored shipment."} {shipment.bookingStatus === "reconciliation_required" ? "Reconciliation is required." : ""}</p> : null}
            {trackingView ? <p className="mt-2 text-xs">Tracking {trackingView.displayStatus || trackingView.currentStatus || "Unavailable"}. Updated {trackingView.lastUpdate || "Unavailable"}.</p> : null}
            {officialLabelReason ? <p className="mt-2 text-xs text-amber-800">{officialLabelReason}</p> : null}
            {trackingReason ? <p className="mt-2 text-xs text-amber-800">{trackingReason}</p> : null}
            <p className="mt-2 text-xs text-amber-800">Automatic shipment cancellation is not available in Phase 1. Cancellation and return automation stay disabled.</p>
          </section>
        </aside>
      </div>
      {dispatchPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-xl font-semibold">Select dispatch stock source</h2>
            <p className="mt-2 text-sm text-gray-600">
              Choose where physical stock should be deducted for this order.
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <button type="button" onClick={() => confirmDispatch("warehouse")} className="rounded-xl bg-[#A68B5B] px-4 py-3 text-sm font-semibold text-white">
                Warehouse
              </button>
              <button type="button" onClick={() => confirmDispatch("shop")} className="rounded-xl bg-black px-4 py-3 text-sm font-semibold text-white">
                Shop
              </button>
            </div>
            <button type="button" onClick={() => setDispatchPrompt(false)} className="mt-4 w-full rounded-xl border px-4 py-2 text-sm">
              Cancel
            </button>
          </div>
        </div>
      )}
      {cancelPrompt && (
        <CancelOrderDialog
          title={cancelPrompt.resolution ? "Cancel shipped order" : "Cancel order"}
          detail={cancelPrompt.resolution
            ? "This restores website stock if it was deducted and physical stock only for the bucket recorded at dispatch. A captured payment is not marked refunded."
            : "Pending and processing orders restore website stock only when this order deducted it. A captured payment is not marked refunded."}
          onClose={() => setCancelPrompt(null)}
          onConfirm={confirmCancellation}
        />
      )}
    </div>
  );
}

function Detail({ label, value }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="font-medium text-gray-800">{value}</p>
    </div>
  );
}

function Row({ label, value, strong = false }) {
  return (
    <div className={`flex justify-between ${strong ? "font-semibold" : ""}`}>
      <span>{label}</span>
      <span>{value == null || value === "" || Number.isNaN(Number(value)) ? (value ?? "Unavailable") : `Rs. ${Number(value).toLocaleString("en-IN")}`}</span>
    </div>
  );
}

export default OrderDetail;
