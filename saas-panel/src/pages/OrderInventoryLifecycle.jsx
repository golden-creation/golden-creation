import React, { useEffect, useState } from "react";
import { getOrderLifecycleMatrix } from "../lib/adminApi";

export default function OrderInventoryLifecycle() {
  const [payload, setPayload] = useState({ matrix: [] });
  const [message, setMessage] = useState("");

  useEffect(() => {
    getOrderLifecycleMatrix()
      .then(setPayload)
      .catch((error) => setMessage(error.message));
  }, []);

  return (
    <div className="mt-6 rounded bg-white p-4 shadow">
      <h2 className="text-lg font-semibold">Order inventory lifecycle</h2>
      <p className="mt-2 text-sm text-gray-600">
        Guarded inspection only. Production order, payment, and Delhivery execution stay unchanged. Manual order stock policy: {payload.manualOrderStockPolicy || "pending_owner_approval"}.
      </p>
      {message && <p className="mt-2 text-sm text-red-700">{message}</p>}
      <div className="mt-3 overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="border-b">
              <th className="px-2 py-2">Event</th>
              <th className="px-2 py-2">Website</th>
              <th className="px-2 py-2">Physical</th>
              <th className="px-2 py-2">Notes</th>
            </tr>
          </thead>
          <tbody>
            {(payload.matrix || []).map((row) => (
              <tr key={row.event} className="border-b">
                <td className="px-2 py-2">{row.event}</td>
                <td className="px-2 py-2">{row.website}</td>
                <td className="px-2 py-2">{row.physical}</td>
                <td className="px-2 py-2">{row.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
