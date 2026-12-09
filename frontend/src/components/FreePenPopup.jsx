import { useState } from "react";
import { Link } from "react-router-dom";
import { API_BASE_URL, saveCustomerSession } from "../lib/api";

const dismissedKey = "gc-free-pen-dismissed";

export function freePenDismissed() {
  return window.sessionStorage.getItem(dismissedKey) === "1";
}

export function dismissFreePen() {
  window.sessionStorage.setItem(dismissedKey, "1");
}

export default function FreePenPopup({ open, onClose, onRegistered }) {
  const [form, setForm] = useState({ fullName: "", email: "", phone: "", marketingConsent: false });
  const [challengeId, setChallengeId] = useState(0);
  const [emailOtp, setEmailOtp] = useState("");
  const [phoneOtp, setPhoneOtp] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return null;

  const start = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API_BASE_URL}/customer/free-pen/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, source: "product-popup" }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Registration could not be started");
      setChallengeId(payload.challengeId);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API_BASE_URL}/customer/free-pen/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeId, emailOtp, phoneOtp }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Verification failed");
      saveCustomerSession(payload);
      dismissFreePen();
      onRegistered(payload.user);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-4 sm:items-center">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-xl font-semibold text-neutral-900">Your First Pen Is On Us!</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="text-2xl leading-none text-neutral-500">×</button>
        </div>
        <p className="mt-2 text-sm text-neutral-600">Register yourself and get a FREE pen from Golden Creation.</p>
        {!challengeId ? (
          <form className="mt-4 space-y-3" onSubmit={start}>
            <input className="w-full rounded border px-3 py-2" placeholder="Full Name" value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} required />
            <input className="w-full rounded border px-3 py-2" type="email" placeholder="Email Address" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
            <input className="w-full rounded border px-3 py-2" placeholder="Mobile Number" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} required />
            <label className="flex items-start gap-2 text-xs text-neutral-600">
              <input type="checkbox" checked={form.marketingConsent} onChange={(event) => setForm({ ...form, marketingConsent: event.target.checked })} />
              Send me occasional Golden Creation offers. This is optional.
            </label>
            <button className="w-full rounded bg-amber-700 px-4 py-2 font-medium text-white" disabled={busy} type="submit">Verify & Register</button>
          </form>
        ) : (
          <form className="mt-4 space-y-3" onSubmit={verify}>
            <input className="w-full rounded border px-3 py-2" inputMode="numeric" placeholder="Email code" value={emailOtp} onChange={(event) => setEmailOtp(event.target.value)} required />
            <input className="w-full rounded border px-3 py-2" inputMode="numeric" placeholder="Mobile code" value={phoneOtp} onChange={(event) => setPhoneOtp(event.target.value)} required />
            <button className="w-full rounded bg-amber-700 px-4 py-2 font-medium text-white" disabled={busy} type="submit">Confirm registration</button>
          </form>
        )}
        {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
        <div className="mt-4 flex flex-wrap gap-3 text-xs text-neutral-500">
          <button type="button" onClick={onClose}>Already registered? Continue Shopping</button>
          <Link to="/privacy-policy">Privacy policy</Link>
          <Link to="/terms-and-conditions">Campaign terms</Link>
        </div>
      </div>
    </div>
  );
}
