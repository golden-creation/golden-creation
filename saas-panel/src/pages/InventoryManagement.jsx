import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getInventoryGates } from "../lib/adminApi";
import InventoryDashboard from "./InventoryDashboard";
import InventoryReconciliationDashboard from "./InventoryReconciliationDashboard";
import BusyStockImport from "./BusyStockImport";
import BusyCorrectionReview from "./BusyCorrectionReview";
import WarehouseStockWorkspace from "./WarehouseStockWorkspace";
import BusyRegisterPreview from "./BusyRegisterPreview";
import BusyTransactionProcessing from "./BusyTransactionProcessing";
import BusyApiIntegration from "./BusyApiIntegration";
import BtcReconciliation from "./BtcReconciliation";
import PhysicalCountWorkspace from "./PhysicalCountWorkspace";
import StockTransferWorkspace from "./StockTransferWorkspace";
import GoogleSheetsFoundation from "./GoogleSheetsFoundation";
import StockMovementHistory from "./StockMovementHistory";
import OrderInventoryLifecycle from "./OrderInventoryLifecycle";
import BusyAdjustmentWorkspace from "./BusyAdjustmentWorkspace";
import WebsiteStockSync from "./WebsiteStockSync";
import InventoryReports from "./InventoryReports";
import {
  INVENTORY_MODULES,
  PRIMARY_INVENTORY_MODULES,
  SECONDARY_INVENTORY_MODULES,
  moduleStatusLabel,
} from "../lib/inventoryReconciliationUi";

function PendingInventoryModule({ module }) {
  const statusLabel = moduleStatusLabel(module.status);
  return (
    <section className="rounded bg-white p-6 shadow">
      <h1 className="text-2xl font-semibold">{module.label}</h1>
      <p className="mt-2 text-sm text-gray-600">
        {statusLabel}. This module is not available in the current read-only inventory foundation.
      </p>
    </section>
  );
}

export default function InventoryManagement() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view") || "dashboard";
  const activeModule = INVENTORY_MODULES.find((module) => module.view === view) || INVENTORY_MODULES[0];
  const [gates, setGates] = useState(null);
  const [toolsOpen, setToolsOpen] = useState(false);

  useEffect(() => {
    getInventoryGates()
      .then(setGates)
      .catch(() => setGates({
        busyApiEnabled: false,
        googleSheetsLive: false,
        websiteSyncProduction: false,
        registerPostingEnabled: false,
      }));
  }, []);

  return (
    <main className="min-h-screen bg-[#F8F6F2] p-4 md:p-6">
      <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        Production execution gates stay disabled unless an internal physical inventory gate is explicitly enabled. Internal stock writes: {gates?.internalInventory?.stockAdjustmentEnabled || gates?.internalInventory?.bulkStockEnabled || gates?.internalInventory?.excelStockImportEnabled ? "enabled" : "disabled"} · Internal transfers: {gates?.internalInventory?.transferCompletionEnabled ? "enabled" : "disabled"} · BUSY API: {gates?.busyApiEnabled ? "enabled" : "disabled"} · Google Sheets live sync: {gates?.googleSheetsLive ? "enabled" : "disabled"} · Website stock synchronization: {gates?.websiteSyncProduction ? "enabled" : "disabled"} · Register posting: {gates?.registerPostingEnabled ? "enabled" : "disabled"} · Genuine BUSY confirm: {gates?.genuineBusyConfirmEnabled ? "enabled" : "disabled"} · Warehouse apply: {gates?.warehouseApplyEnabled || gates?.godownApplyEnabled ? "enabled" : "disabled"} · Sellable-stock policy: pending owner approval. Missing shop counts stay Not Counted. Warehouse recorded balances stay unverified until staff confirmation.
      </p>
      <nav className="mb-5 flex flex-wrap gap-2">
        {PRIMARY_INVENTORY_MODULES.map((module) => {
          const selected = module.view === view || ((view === "dashboard" || view === "operational") && module.key === "dashboard");
          return (
            <button
              key={module.key}
              type="button"
              onClick={() => setSearchParams(module.view === "dashboard" ? {} : { view: module.view })}
              className={`rounded px-3 py-2 text-xs ${selected ? "bg-[#A68B5B] text-white" : "bg-white text-gray-800"}`}
            >
              {module.label}
            </button>
          );
        })}
        <button type="button" onClick={() => setToolsOpen((current) => !current)} className="rounded border bg-white px-3 py-2 text-xs">
          {toolsOpen ? "Hide tools" : "Tools"}
        </button>
      </nav>
      {toolsOpen && (
        <nav className="mb-5 flex flex-wrap gap-2">
          {SECONDARY_INVENTORY_MODULES.map((module) => (
            <button
              key={module.key}
              type="button"
              onClick={() => setSearchParams({ view: module.view })}
              className={`rounded px-3 py-2 text-xs ${module.view === view ? "bg-[#A68B5B] text-white" : "bg-white text-gray-700"}`}
            >
              {module.label}
            </button>
          ))}
          <Link to="/inventory?view=overview" className="rounded bg-white px-3 py-2 text-xs text-gray-700">Reconciliation overview</Link>
        </nav>
      )}
      {view === "dashboard" || view === "operational" || view === "" ? (
        <InventoryDashboard />
      ) : view === "overview" ? (
        <InventoryReconciliationDashboard />
      ) : view === "busy-import" ? (
        <BusyStockImport />
      ) : view === "busy-correction" ? (
        <BusyCorrectionReview />
      ) : view === "shop" ? (
        <PhysicalCountWorkspace bucket="shop" />
      ) : view === "warehouse" || view === "godown" ? (
        <WarehouseStockWorkspace />
      ) : view === "purchase" || view === "sales" ? (
        <BusyTransactionProcessing key={view} view={view} />
      ) : view === "delivery-challan" ? (
        <BusyRegisterPreview key={view} view={view} />
      ) : view === "busy-api" ? (
        <BusyApiIntegration />
      ) : view === "btc" ? (
        <BtcReconciliation />
      ) : view === "transfer" ? (
        <StockTransferWorkspace />
      ) : view === "sheets" ? (
        <GoogleSheetsFoundation />
      ) : view === "lifecycle" ? (
        <OrderInventoryLifecycle />
      ) : view === "adjustment" ? (
        <BusyAdjustmentWorkspace />
      ) : view === "website-sync" ? (
        <WebsiteStockSync />
      ) : view === "history" ? (
        <StockMovementHistory />
      ) : view === "reports" ? (
        <InventoryReports />
      ) : (
        <PendingInventoryModule module={activeModule} />
      )}
    </main>
  );
}
