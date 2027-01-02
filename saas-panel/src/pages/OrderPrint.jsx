import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import OrderPrintDocument from "../components/OrderPrintDocument";
import {
  downloadAdminBulkOrderPrintPdf,
  downloadAdminOrderPrintPdf,
  getAdminBulkOrderPrint,
  getAdminOrderPrint,
} from "../lib/adminApi";
import {
  ORDER_PRINT_DOCUMENTS,
  bulkPrintState,
  normalizePrintDocumentType,
  parsePrintIds,
} from "../lib/orderPrint";
import "../styles/order-print.css";

export default function OrderPrint() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const documentType = normalizePrintDocumentType(searchParams.get("doc"));
  const ids = useMemo(() => (id ? parsePrintIds(id) : parsePrintIds(searchParams.get("ids"))), [id, searchParams]);
  const [dto, setDto] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError("");
      setDto(null);
      const selection = bulkPrintState(ids);
      if (!selection.ok) {
        setError(selection.message);
        setLoading(false);
        return;
      }
      try {
        const payload = ids.length === 1
          ? await getAdminOrderPrint(ids[0], documentType)
          : await getAdminBulkOrderPrint(ids, documentType);
        if (!cancelled) setDto(payload);
      } catch (loadError) {
        if (!cancelled) setError(loadError.message || "Unable to load the print preview.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [ids, documentType]);

  const changeDocument = (nextType) => {
    const next = new URLSearchParams(searchParams);
    next.set("doc", nextType);
    if (!id) next.set("ids", ids.join(","));
    setSearchParams(next);
  };

  const downloadPdf = async () => {
    setPdfBusy(true);
    setError("");
    try {
      if (ids.length === 1) await downloadAdminOrderPrintPdf(ids[0], documentType);
      else await downloadAdminBulkOrderPrintPdf(ids, documentType);
    } catch (downloadError) {
      setError(downloadError.message || "Unable to generate the PDF.");
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="order-print-preview">
      <div className="order-print-toolbar no-print">
        <div>
          <p className="text-sm font-semibold">Print preview</p>
          <p className="text-xs text-white/80">Read-only. Printing does not change the order.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={documentType} onChange={(event) => changeDocument(event.target.value)}>
            {ORDER_PRINT_DOCUMENTS.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
          <button type="button" className="bg-white text-[#1B332F]" onClick={() => window.print()} disabled={!dto}>
            Print
          </button>
          <button type="button" className="bg-[#A68B5B] text-white" onClick={downloadPdf} disabled={!dto || pdfBusy}>
            {pdfBusy ? "Preparing PDF..." : "Download PDF"}
          </button>
          <button type="button" className="bg-white/10 text-white" onClick={() => navigate(id ? `/orders/${id}` : "/orders")}>
            Back
          </button>
        </div>
      </div>

      {loading ? <p className="p-6 text-sm text-slate-600">Loading print preview...</p> : null}
      {error ? <p className="no-print mx-4 mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      {dto?.orders?.map((order) => (
        <OrderPrintDocument key={order.id} dto={dto} order={order} />
      ))}
    </div>
  );
}
