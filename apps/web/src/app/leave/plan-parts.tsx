"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export type Plan = {
  id: string; startDate: string; endDate: string; workingDays: number; status: string;
  managerConfirmedAt: string | null; employeeConfirmedAt: string | null; monthBreakdown: Record<string, string[]>;
};

const STATUS_STYLE: Record<string, string> = {
  PLANNED: "bg-amber-50 text-amber-800 ring-amber-200", CONFIRMED: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  COMPLETED: "bg-slate-100 text-slate-700 ring-slate-300", EXPIRED: "bg-slate-100 text-slate-500 ring-slate-300",
};
const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const stamp = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" }) : null);

async function post(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { ok: res.ok, json: await res.json().catch(() => ({})) };
}

export function PlanCard({ plan, role, today }: { plan: Plan; role: "MANAGER" | "EMPLOYEE" | "OTHER"; today: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const started = plan.startDate <= today;
  const myDone = role === "MANAGER" ? plan.managerConfirmedAt : role === "EMPLOYEE" ? plan.employeeConfirmedAt : null;
  async function run(url: string, body?: unknown) {
    setBusy(true); setMsg("");
    const { ok, json } = await post(url, body);
    setBusy(false);
    if (ok) router.refresh(); else setMsg(json.message ?? "Could not complete that.");
  }
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{fmt(plan.startDate)} → {fmt(plan.endDate)}</span>
        <span className="text-slate-600">{plan.workingDays} working day{plan.workingDays === 1 ? "" : "s"}</span>
        <span className={`badge ${STATUS_STYLE[plan.status] ?? ""}`}>{plan.status[0] + plan.status.slice(1).toLowerCase()}</span>
      </div>
      {Object.keys(plan.monthBreakdown).length > 1 && (
        <p className="text-xs text-slate-600">Spans payroll months: {Object.entries(plan.monthBreakdown).map(([m, d]) => `${m} (${d.length} days)`).join(", ")}. Each month is paid on its own days.</p>
      )}
      {plan.status === "PLANNED" && (
        <ul className="text-xs text-slate-600">
          <li>Manager: {plan.managerConfirmedAt ? `confirmed ${stamp(plan.managerConfirmedAt)}` : "not yet confirmed"}</li>
          <li>Employee: {plan.employeeConfirmedAt ? `confirmed ${stamp(plan.employeeConfirmedAt)}` : "not yet confirmed"}</li>
        </ul>
      )}
      {plan.status === "CONFIRMED" && <p className="text-xs text-slate-600">Confirmed by both on {stamp(plan.managerConfirmedAt)} (manager) and {stamp(plan.employeeConfirmedAt)} (employee). These dates are locked once the block starts.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {plan.status === "PLANNED" && role !== "OTHER" && !started && !myDone && (
          <button className="btn btn-primary" disabled={busy} onClick={() => run(`/api/leave/plans/${plan.id}/confirm`)}>
            {role === "MANAGER" ? "Confirm as manager" : "Confirm my leave"}
          </button>
        )}
        {role === "MANAGER" && ["PLANNED", "CONFIRMED"].includes(plan.status) && !started && !cancelling && (
          <button className="btn" onClick={() => setCancelling(true)}>Cancel plan</button>
        )}
        {cancelling && (
          <>
            <input className="input w-64" placeholder="Reason for cancelling" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button className="btn" disabled={busy} onClick={() => run(`/api/leave/plans/${plan.id}/cancel`, { reason })}>Confirm cancel</button>
          </>
        )}
        {msg && <span role="alert" className="text-red-700">{msg}</span>}
      </div>
    </div>
  );
}

export function PlanForm({ employeeId, available }: { employeeId: string; available: number }) {
  const router = useRouter();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  async function suggest(s: string) {
    setStart(s);
    if (!s) return;
    const res = await fetch(`/api/leave/suggest?employeeId=${employeeId}&start=${s}`);
    const j = await res.json();
    if (res.ok && j.endDate) setEnd(j.endDate);
  }
  async function create() {
    setBusy(true); setMsg("");
    const { ok, json } = await post("/api/leave/plans", { employeeId, startDate: start, endDate: end });
    setBusy(false);
    if (ok) { setStart(""); setEnd(""); router.refresh(); } else setMsg(json.message ?? "Could not create the plan.");
  }
  if (available <= 0) return <p className="text-xs text-slate-500">No leave available to plan.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-600">The whole available balance ({available} day{available === 1 ? "" : "s"}) must be taken as one block of consecutive working days. Pick a start date and the end date is filled in for you (Sundays are skipped; blocks with a public holiday are not allowed).</p>
      <div className="flex flex-wrap items-end gap-2">
        <div><label className="label">First day</label><input type="date" className="input" value={start} onChange={(e) => suggest(e.target.value)} /></div>
        <div><label className="label">Last day</label><input type="date" className="input" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
        <button className="btn btn-primary" disabled={busy || !start || !end} onClick={create}>Plan leave</button>
        {msg && <span role="alert" className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
}

export function AdminTools({ employees }: { employees: { id: string; name: string }[] }) {
  const router = useRouter();
  const [emp, setEmp] = useState(employees[0]?.id ?? "");
  const [days, setDays] = useState("");
  const [note, setNote] = useState("");
  const [month, setMonth] = useState("");
  const [msg, setMsg] = useState("");
  async function adjust() {
    const { ok, json } = await post("/api/leave/adjust", { employeeId: emp, days: Number(days), note });
    setMsg(ok ? "Balance adjusted." : json.message ?? "Failed.");
    if (ok) { setDays(""); setNote(""); router.refresh(); }
  }
  async function credit() {
    const { ok, json } = await post("/api/leave/credit-awards", { month });
    setMsg(ok ? `Credited ${json.credited.length} award(s) for ${month}.` : json.message ?? "Failed.");
    if (ok) router.refresh();
  }
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="font-medium">Administrator tools</h2>
      <div className="flex flex-wrap items-end gap-2">
        <div><label className="label">Employee</label><select className="input" value={emp} onChange={(e) => setEmp(e.target.value)}>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></div>
        <div><label className="label">Days (+/−)</label><input className="input w-24" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} /></div>
        <div className="min-w-56 flex-1"><label className="label">Reason (e.g. opening balance)</label><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <button className="btn" onClick={adjust}>Adjust balance</button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div><label className="label">Credit monthly awards for a finished month</label><input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
        <button className="btn" disabled={!month} onClick={credit}>Credit awards</button>
        <span className="text-xs text-slate-500">Temporary: step 6 will do this automatically when a month is locked. Safe to repeat.</span>
      </div>
      {msg && <p role="status" className="text-sm text-slate-700">{msg}</p>}
    </section>
  );
}
