import { useEffect, useState } from "react";
import { downloadAdminXlsx, getFreePenRegistrations } from "../lib/adminApi";

export default function FreePenRegistrations() {
  const [rows, setRows] = useState([]);
  const [totals, setTotals] = useState({ total: 0, available: 0, redeemed: 0 });
  const [search, setSearch] = useState("");
  const [rewardStatus, setRewardStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState("");

  const load = async (nextPage = page) => {
    const params = new URLSearchParams({ page: String(nextPage), limit: "25" });
    if (search) params.set("search", search);
    if (rewardStatus) params.set("rewardStatus", rewardStatus);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    try {
      const payload = await getFreePenRegistrations(params.toString());
      setRows(payload.rows || []);
      setTotals(payload);
      setPage(nextPage);
      setMessage("");
    } catch (error) {
      setMessage(error.message || "Free pen registrations are unavailable");
    }
  };

  useEffect(() => {
    load(1);
  }, []);

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Free Pen Registrations</h1>
        <button type="button" onClick={() => downloadAdminXlsx("free-pen-registrations")}>Export Excel</button>
      </div>
      <p>Verified registrations: {totals.total}. Available rewards: {totals.available}. Redeemed: {totals.redeemed}.</p>
      <div className="flex flex-wrap gap-2">
        <input placeholder="Name, email or mobile" value={search} onChange={(event) => setSearch(event.target.value)} />
        <select value={rewardStatus} onChange={(event) => setRewardStatus(event.target.value)}>
          <option value="">All reward statuses</option>
          <option>Pending</option>
          <option>Available</option>
          <option>Redeemed</option>
          <option>Cancelled</option>
        </select>
        <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        <button type="button" onClick={() => load(1)}>Search</button>
      </div>
      {message && <p>{message}</p>}
      <table className="w-full text-left text-sm">
        <thead>
          <tr>
            <th>Registration</th><th>Customer</th><th>Name</th><th>Email</th><th>Mobile</th><th>Email verified</th><th>Mobile verified</th><th>Registered</th><th>Source</th><th>Reward</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>{row.id}</td>
              <td>{row.user_id}</td>
              <td>{row.full_name}</td>
              <td>{row.email_normalized}</td>
              <td>{row.phone_e164}</td>
              <td>{row.email_verified ? "Verified" : "Pending"}</td>
              <td>{row.phone_verified ? "Verified" : "Pending"}</td>
              <td>{row.created_at}</td>
              <td>{row.source}</td>
              <td>{row.reward_status}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" disabled={page < 2} onClick={() => load(page - 1)}>Previous</button>
      <button type="button" onClick={() => load(page + 1)}>Next</button>
    </div>
  );
}
