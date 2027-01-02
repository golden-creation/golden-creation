import { formatCurrency } from "../lib/api";
import { resolveProductOffer } from "../lib/productOffer";

export default function PriceOffer({ price, comparePrice, mrp, percent, className = "", fractionDigits }) {
  const offer = resolveProductOffer({ price, comparePrice, mrp, percent });
  const money = (value) => formatCurrency(value, { fractionDigits });

  return (
    <span className={`inline-flex flex-wrap items-baseline gap-x-2 gap-y-1 ${className}`}>
      <span className="font-bold text-[color:var(--gc-price,#1B332F)]">{money(offer.sellingPrice)}</span>
      {offer.active && (
        <>
          <span className="text-sm text-gray-400 line-through">{money(offer.mrp)}</span>
          <span className="text-xs font-semibold text-green-700">{offer.percent}% OFF</span>
          <span className="text-xs text-gray-500">Save {money(offer.savings)}</span>
        </>
      )}
    </span>
  );
}
