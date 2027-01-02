import React from "react";
import PhysicalCountWorkspace from "./PhysicalCountWorkspace";
import GodownWarehousePreview from "./GodownWarehousePreview";

export default function WarehouseStockWorkspace() {
  return (
    <div>
      <h1 className="text-2xl font-semibold">Warehouse Stock</h1>
      <p className="mt-2 text-sm text-gray-600">
        Warehouse and the former Godown location are the same physical warehouse. Shop and Warehouse are the only physical stock buckets. BUSY Main Store is combined book stock, not a third physical location. Recorded warehouse balances and warehouse physical counts stay separate and are never added together. Shop physical stock is never calculated as BUSY minus warehouse.
      </p>
      <section className="mt-5">
        <PhysicalCountWorkspace bucket="warehouse" embedded />
      </section>
      <section className="mt-8">
        <GodownWarehousePreview />
      </section>
    </div>
  );
}
