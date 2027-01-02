import React, { useEffect, useState } from "react";
import { getBusyApiIntegrationStatus } from "../lib/adminApi";

export default function BusyApiIntegration() {
  const [status, setStatus] = useState(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    getBusyApiIntegrationStatus()
      .then(setStatus)
      .catch((error) => setMessage(error.message));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-semibold">BUSY API Integration</h1>
      <p className="mt-2 text-sm text-gray-600">
        Official BUSY documentation and access are pending. The network adapter stays disabled. Excel remains the active inventory source, and future API records will use the same transaction engine.
      </p>
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      {status && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <p className="text-sm">Documentation pending: {status.documentationPending ? "Yes" : "No"}</p>
          <p className="mt-1 text-sm">Access pending: {status.accessPending ? "Yes" : "No"}</p>
          <p className="mt-1 text-sm">Network enabled: {status.networkEnabled ? "Yes" : "No"}</p>
          <p className="mt-1 text-sm">Credentials stored server-side: {status.credentialsServerSide ? "Yes" : "No"}</p>
          <p className="mt-3 text-sm">{status.message}</p>
          <ul className="mt-3 list-disc pl-5 text-sm">
            {(status.capabilities || []).map((capability) => (
              <li key={capability}>{capability}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
