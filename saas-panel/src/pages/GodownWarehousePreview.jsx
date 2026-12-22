import React, { useState } from "react";
import {
  confirmGodownWorkbook,
  inspectGodownWorkbook,
  previewGodownWorkbook,
  reviewGodownWorkbook,
} from "../lib/adminApi";

export default function GodownWarehousePreview() {
  const [file, setFile] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [preview, setPreview] = useState(null);
  const [staffNote, setStaffNote] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Godown Recorded Warehouse Stock</h1>
      <p className="mt-2 text-sm text-gray-600">
        Godown Excel is recorded warehouse stock, not a verified physical count. Count date and UOM are not invented. Warehouse quantities are staged for staff verification and are not applied to operational stock.
      </p>
      <section className="mt-5 rounded bg-white p-4 shadow">
        <input
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={async (event) => {
            const next = event.target.files?.[0];
            if (!next) return;
            setBusy(true);
            try {
              const response = await inspectGodownWorkbook(next);
              setFile(next);
              setInspect(response);
              setPreview(null);
              setMessage("");
            } catch (error) {
              setMessage(error.message || "Unable to inspect Godown workbook");
            } finally {
              setBusy(false);
            }
          }}
        />
        {inspect && (
          <p className="mt-3 text-sm text-gray-700">
            Worksheet {inspect.worksheets?.[0]?.name || "Products"} · Count date unknown · Verification unverified recorded balance
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!file || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const response = await previewGodownWorkbook(file, { worksheetName: "Products", headerRow: 1 });
                setPreview(response);
                setMessage(`Preview ready: ${response.summary.totalRows} recorded rows. Operational stock was not changed.`);
              } catch (error) {
                setMessage(error.message || "Unable to preview Godown workbook");
              } finally {
                setBusy(false);
              }
            }}
            className="rounded bg-[#A68B5B] px-4 py-2 text-sm text-white disabled:opacity-50"
          >
            Preview recorded balances
          </button>
          {preview?.previewToken && (
            <>
              <input
                value={staffNote}
                onChange={(event) => setStaffNote(event.target.value)}
                placeholder="Staff verification note"
                className="rounded border px-3 py-2 text-sm"
              />
              <button
                type="button"
                className="rounded bg-white px-4 py-2 text-sm shadow"
                onClick={async () => {
                  try {
                    const response = await reviewGodownWorkbook({ previewToken: preview.previewToken, staffNote });
                    setPreview(response);
                    setMessage("Staff review saved on the staging preview only.");
                  } catch (error) {
                    setMessage(error.message || "Unable to save staff review");
                  }
                }}
              >
                Save staff review
              </button>
              <button
                type="button"
                className="rounded bg-black px-4 py-2 text-sm text-white"
                onClick={async () => {
                  try {
                    await confirmGodownWorkbook();
                  } catch (error) {
                    setMessage(error.message || "Godown quantities cannot be applied");
                  }
                }}
              >
                Apply warehouse quantities
              </button>
            </>
          )}
        </div>
      </section>
      {message && <p className="mt-4 rounded border border-[#D6BE8C] bg-[#FFF9E6] p-3 text-sm text-[#6E4D13]">{message}</p>}
      {preview && (
        <section className="mt-4 overflow-x-auto rounded bg-white shadow">
          <div className="border-b px-4 py-3 text-sm">
            Rows {preview.summary.totalRows} · Missing balance {preview.summary.missingBalance} · Blank IN/OUT {preview.summary.blankMovement} · Balance disagreement {preview.summary.balanceDisagreement} · Absent from BUSY {preview.summary.absentFromBusy}
          </div>
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="bg-gray-50 text-left">
                <th className="px-3 py-2">Variant SKU</th>
                <th className="px-3 py-2">QTY</th>
                <th className="px-3 py-2">IN</th>
                <th className="px-3 py-2">OUT</th>
                <th className="px-3 py-2">Balance</th>
                <th className="px-3 py-2">UOM</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.slice(0, 50).map((row) => (
                <tr key={`${row.rowNumber}-${row.variantSku}`} className="border-t">
                  <td className="px-3 py-2 font-mono text-xs">{row.variantSku}</td>
                  <td className="px-3 py-2">{row.qty ?? "—"}</td>
                  <td className="px-3 py-2">{row.inboundBlank ? "blank" : row.inbound}</td>
                  <td className="px-3 py-2">{row.outboundBlank ? "blank" : row.outbound}</td>
                  <td className="px-3 py-2">{row.balanceMissing ? "missing" : row.balance}</td>
                  <td className="px-3 py-2">{row.uom || "Not mapped"}</td>
                  <td className="px-3 py-2">{row.staffReviewStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
