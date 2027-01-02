import logo from "../assets/golden-creation-official-logo.png";
import { formatPrintMoney, packingSlipOmitsFinancials } from "../lib/orderPrint";

function Thumb({ item }) {
  if (item.thumbnailUrl) {
    return <img className="order-print-thumb" src={item.thumbnailUrl} alt="" />;
  }
  return <div className="order-print-placeholder">No image</div>;
}

export default function OrderPrintDocument({ dto, order }) {
  const packingSlip = packingSlipOmitsFinancials(dto.documentType);
  return (
    <article className="order-print-sheet">
      <div className="order-print-brandbar" />
      <header className="order-print-header">
        <div>
          <img src={logo} alt="Golden Creation" />
          <p className="mt-2 text-xs text-slate-600">
            {dto.business.addressLines.join(" · ")}
          </p>
          <p className="text-xs text-slate-600">
            Tel. {dto.business.telephone} · Mobile {dto.business.mobile} · {dto.business.email}
          </p>
          <p className="text-xs text-slate-600">GSTIN {dto.business.gstin}</p>
        </div>
        <div className="text-right">
          <p className="text-xl font-semibold text-[#1B332F]">{dto.documentTitle}</p>
          {dto.notTaxInvoice ? <p className="order-print-kicker">Not a tax invoice</p> : <p className="order-print-kicker">Internal packing document</p>}
          <p className="mt-2 text-sm font-semibold">
            {order.sequentialOrderNo || order.orderNumber}
          </p>
          <p className="text-xs text-slate-600">Order number {order.orderNumber}</p>
        </div>
      </header>

      <div className="order-print-meta mt-4 grid gap-2 text-sm md:grid-cols-2">
        <p>Order date: {order.orderDateIst || "Unavailable"}</p>
        <p className="md:text-right">Printed: {order.printedAtIst || dto.printedAtIst}</p>
        <p>Status: {order.orderStatus}</p>
      </div>

      <div className="order-print-addresses mt-4 grid gap-4 text-sm md:grid-cols-2">
        <section>
          <h2 className="font-semibold text-[#1B332F]">Customer</h2>
          <p>{order.customer.name}</p>
          <p>{order.customer.phone || "Mobile not recorded"}</p>
          <p>{order.customer.email || "Email not recorded"}</p>
        </section>
        <section>
          <h2 className="font-semibold text-[#1B332F]">Shipping address</h2>
          <p>{order.shippingAddress.street || "Street not recorded"}</p>
          <p>{[order.shippingAddress.city, order.shippingAddress.state].filter(Boolean).join(", ") || "City / state not recorded"}</p>
          <p>PIN {order.shippingAddress.pin || "not recorded"}</p>
        </section>
      </div>

      <section className="mt-3 text-sm">
        <h2 className="font-semibold text-[#1B332F]">Billing address</h2>
        <p>{order.billingAddress.recorded ? order.billingAddress.formatted : order.billingAddress.note}</p>
      </section>

      <table className="order-print-table">
        <thead>
          <tr>
            <th>Image</th>
            <th>Product</th>
            <th>SKU</th>
            <th>Variant</th>
            <th>Qty</th>
            {!packingSlip && <th>Price</th>}
            {!packingSlip && <th>Total</th>}
          </tr>
        </thead>
        <tbody>
          {order.items.map((item) => (
            <tr key={item.id}>
              <td><Thumb item={item} /></td>
              <td>
                <p>{item.productName}</p>
                {item.bundleName ? <p className="text-xs text-[#8A541E]">Bundle: {item.bundleName}</p> : null}
                {item.thumbnailNote ? <p className="text-[10px] text-slate-500">{item.thumbnailNote}</p> : null}
              </td>
              <td>
                {item.sku || "—"}
                {item.skuSource === "live-product-fallback" ? " *" : ""}
              </td>
              <td>{item.variantTitle || "—"}</td>
              <td>{item.quantity}</td>
              {!packingSlip && <td>{formatPrintMoney(item.unitPrice)}</td>}
              {!packingSlip && <td>{formatPrintMoney(item.lineTotal)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {order.items.some((item) => item.skuSource === "live-product-fallback") ? (
        <p className="mt-2 text-[11px] text-slate-500">* Live product SKU fallback; historical SKU was not stored on the order item.</p>
      ) : null}

      {!packingSlip && order.totals && order.payment ? (
        <div className="order-print-totals text-sm">
          <div><span>Subtotal</span><span>{formatPrintMoney(order.totals.subtotal)}</span></div>
          {Number(order.totals.discountAmount) > 0 ? (
            <div>
              <span>Discount{order.totals.discountCode ? ` (${order.totals.discountCode})` : ""}</span>
              <span>-{formatPrintMoney(order.totals.discountAmount)}</span>
            </div>
          ) : null}
          <div><span>Shipping</span><span>{formatPrintMoney(order.totals.shipping)}</span></div>
          {Number(order.totals.includedGst) > 0 ? (
            <div><span>Included GST</span><span>{formatPrintMoney(order.totals.includedGst)}</span></div>
          ) : null}
          <div>
            <span>{order.totals.gstLabel}</span>
            <span>{Number(order.totals.additionalGst) > 0 ? formatPrintMoney(order.totals.additionalGst) : "Included"}</span>
          </div>
          <div className="font-semibold"><span>Grand total</span><span>{formatPrintMoney(order.totals.grandTotal)}</span></div>
          <div><span>Payment method</span><span>{order.payment.methodLabel}</span></div>
          <div><span>Payment status</span><span>{order.payment.status}</span></div>
          <div><span>Amount paid</span><span>{formatPrintMoney(order.payment.amountPaid)}</span></div>
          <div><span>COD due</span><span>{formatPrintMoney(order.payment.codDue)}</span></div>
          {order.payment.methodLabel === "Partial COD" && order.payment.partialAdvancePercent != null ? (
            <div><span>Advance locked at order</span><span>{order.payment.partialAdvancePercent}%</span></div>
          ) : null}
          {order.payment.collectedAtIst ? (
            <div><span>COD collected</span><span>{order.payment.collectedAtIst}</span></div>
          ) : null}
        </div>
      ) : null}

      {order.porterNote ? <p className="mt-3 text-xs text-slate-600">{order.porterNote}</p> : null}

      <div className="order-print-signatures text-sm">
        <div><span>Packed by</span></div>
        <div><span>Checked by</span></div>
        <div><span>Date</span></div>
      </div>
    </article>
  );
}
