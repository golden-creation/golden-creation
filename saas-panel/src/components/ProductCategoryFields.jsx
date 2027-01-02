import React, { useMemo, useState } from "react";
import RemoteLookup from "./RemoteLookup";

function categoryPath(option) {
  return option?.path || option?.label || option?.name || "";
}

export default function ProductCategoryFields({
  primary,
  additional = [],
  onPrimaryChange,
  onAdditionalChange,
  error = "",
}) {
  const [lookup, setLookup] = useState(null);
  const selectedIds = useMemo(
    () => new Set([primary?.id, ...additional.map((item) => item.id)].filter(Boolean).map(Number)),
    [primary, additional]
  );

  const addAdditional = (option) => {
    setLookup(null);
    if (!option?.id) return;
    if (Number(option.id) === Number(primary?.id)) return;
    if (selectedIds.has(Number(option.id))) return;
    onAdditionalChange([...additional, option]);
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="text-sm font-medium">Primary Category <span className="text-red-500">*</span></label>
        <RemoteLookup
          type="categories"
          value={primary}
          onChange={(option) => {
            onPrimaryChange(option);
            if (option?.id) {
              onAdditionalChange(additional.filter((item) => Number(item.id) !== Number(option.id)));
            }
          }}
          placeholder="Search primary category..."
        />
        {primary?.path ? <p className="mt-1 text-xs text-gray-500">{primary.path}</p> : null}
      </div>

      <div>
        <label className="text-sm font-medium">Additional Categories</label>
        <RemoteLookup
          type="categories"
          value={lookup}
          onChange={addAdditional}
          placeholder="Search additional category..."
        />
        <div className="mt-2 flex flex-wrap gap-2">
          {additional.map((item) => (
            <span key={item.id} className="inline-flex items-center gap-2 rounded-full bg-[#93c57287] px-3 py-1 text-xs text-[#1B332F]">
              <span>{categoryPath(item)}</span>
              <button
                type="button"
                onClick={() => onAdditionalChange(additional.filter((row) => Number(row.id) !== Number(item.id)))}
                className="font-semibold"
              >
                Remove
              </button>
            </span>
          ))}
        </div>
      </div>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
