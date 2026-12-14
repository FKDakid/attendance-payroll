"use client";
import { formatCents } from "attendance-payroll-engine";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { formatHourly, parseRand, previewRates } from "@/lib/rates";

type Emp = {
  id: string; staffNumber: string; firstName: string; middleName: string | null; surname: string; department: string; jobTitle: string;
  monthlySalaryCents: number; shiftMinutes: number; employmentStart: string; employmentEnd: string | null; active: boolean;
};
const empty = { staffNumber: "", firstName: "", middleName: "", surname: "", department: "", jobTitle: "", salary: "", shift: "480", start: "", end: "", reason: "" };
type Form = typeof empty;

function RatesBox({ salary, shift }: { salary: string; shift: string }) {
  const cents = parseRand(salary);
  const r = useMemo(() => (cents && cents > 0 ? previewRates(cents, Number(shift)) : null), [cents, shift]);
  if (!r) return <p className="text-xs text-slate-500">Enter a monthly salary (for example 4500 or 4,500.00) to see the rates.</p>;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md bg-slate-50 p-3 text-sm sm:grid-cols-5">
      <div><dt className="text-xs text-slate-500">Daily rate (÷ 25)</dt><dd className="font-medium">{formatCents(r.dailyCents)}</dd></div>
      <div><dt className="text-xs text-slate-500">Hourly rate</dt><dd className="font-medium">{formatHourly(r.hourlyUnits)}</dd></div>
      <div><dt className="text-xs text-slate-500">Overtime per hour (1.5×)</dt><dd className="font-medium">{formatCents(r.overtimeNormalHourCents)}</dd></div>
      <div><dt className="text-xs text-slate-500">Rest day / holiday (2×)</dt><dd className="font-medium">{formatCents(r.overtimeRestHolidayHourCents)}</dd></div>
      <div><dt className="text-xs text-slate-500">Shift window ends</dt><dd className="font-medium">{r.shiftEnd}</dd></div>
    </dl>
  );
}

function EmployeeForm({ initial, existing, onDone }: { initial: Form; existing?: Emp; onDone: () => void }) {
  const router = useRouter();
  const [f, setF] = useState<Form>(initial);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const payChanged = !!existing && (parseRand(f.salary) !== existing.monthlySalaryCents || Number(f.shift) !== existing.shiftMinutes);

  async function save() {
    const cents = parseRand(f.salary);
    if (cents === null) { setMsg("Enter the salary as an amount such as 4500 or 4,500.00."); return; }
    setBusy(true); setMsg("");
    const body = { staffNumber: f.staffNumber, firstName: f.firstName, middleName: f.middleName || null, surname: f.surname, department: f.department,
      jobTitle: f.jobTitle, monthlySalaryCents: cents, shiftMinutes: Number(f.shift), employmentStart: f.start, employmentEnd: f.end || null };
    const res = existing
      ? await fetch(`/api/employees/${existing.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ patch: body, reason: f.reason }) })
      : await fetch("/api/employees", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok) { router.refresh(); onDone(); } else setMsg(j.message ?? "Could not save.");
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-6">
        <div><label className="label">Staff number</label><input className="input" value={f.staffNumber} onChange={set("staffNumber")} /></div>
        <div className="sm:col-span-2"><label className="label">First name</label><input className="input" value={f.firstName} onChange={set("firstName")} /></div>
        <div><label className="label">Middle name</label><input className="input" value={f.middleName} onChange={set("middleName")} /></div>
        <div className="sm:col-span-2"><label className="label">Surname</label><input className="input" value={f.surname} onChange={set("surname")} /></div>
        <div className="sm:col-span-2"><label className="label">Department</label><input className="input" value={f.department} onChange={set("department")} /></div>
        <div className="sm:col-span-2"><label className="label">Job title</label><input className="input" value={f.jobTitle} onChange={set("jobTitle")} /></div>
        <div className="sm:col-span-2"><label className="label">Monthly salary (E)</label><input className="input" inputMode="decimal" placeholder="e.g. 4500" value={f.salary} onChange={set("salary")} /></div>
        <div><label className="label">Shift length</label>
          <select className="input" value={f.shift} onChange={set("shift")}><option value="450">7.5 hours</option><option value="480">8 hours</option><option value="540">9 hours</option></select>
        </div>
        <div className="sm:col-span-2"><label className="label">First day of employment</label><input type="date" className="input" value={f.start} onChange={set("start")} /></div>
        <div className="sm:col-span-2"><label className="label">Last day (leave empty if still employed)</label><input type="date" className="input" value={f.end} onChange={set("end")} /></div>
      </div>
      <RatesBox salary={f.salary} shift={f.shift} />
      {payChanged && (
        <div><label className="label">Reason for changing salary or shift (required)</label><input className="input" value={f.reason} onChange={set("reason")} placeholder="e.g. Annual increase from 1 January" /></div>
      )}
      <div className="flex items-center gap-2">
        <button className="btn btn-primary" disabled={busy} onClick={save}>{existing ? "Save changes" : "Register employee"}</button>
        <button className="btn" onClick={onDone}>Cancel</button>
        {msg && <span role="alert" className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
}

export function EmployeeManager({ initial, canEdit }: { initial: (Emp & { rates: ReturnType<typeof previewRates> })[]; canEdit: boolean }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [msg, setMsg] = useState("");
  const toForm = (e: Emp): Form => ({ staffNumber: e.staffNumber, firstName: e.firstName, middleName: e.middleName ?? "", surname: e.surname, department: e.department,
    jobTitle: e.jobTitle, salary: (e.monthlySalaryCents / 100).toFixed(2), shift: String(e.shiftMinutes), start: e.employmentStart, end: e.employmentEnd ?? "", reason: "" });

  async function toggleActive(e: Emp) {
    setMsg("");
    const res = await fetch(`/api/employees/${e.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ patch: { active: !e.active } }) });
    const j = await res.json().catch(() => ({}));
    if (res.ok) router.refresh(); else setMsg(j.message ?? "Could not change status.");
  }
  const shown = initial.filter((e) => showInactive || e.active);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        {canEdit && !adding && <button className="btn btn-primary" onClick={() => { setAdding(true); setEditing(null); }}>Register new employee</button>}
        <label className="ml-auto flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive</label>
        {msg && <span role="alert" className="text-sm text-red-700">{msg}</span>}
      </div>
      {adding && <section className="rounded-lg border border-slate-200 bg-white p-4"><h2 className="mb-3 font-medium">New employee</h2><EmployeeForm initial={empty} onDone={() => setAdding(false)} /></section>}
      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
        {shown.length === 0 && <p className="p-4 text-sm text-slate-600">No employees yet.</p>}
        {shown.map((e) => (
          <div key={e.id} className="space-y-3 p-4">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="font-medium">{e.firstName} {e.middleName} {e.surname}</span>
              <span className="text-xs text-slate-500">{e.staffNumber} · {e.department} · {e.jobTitle}</span>
              {!e.active && <span className="badge bg-slate-100 text-slate-600 ring-slate-300">Inactive</span>}
              <span className="ml-auto text-sm tabular-nums">{formatCents(e.monthlySalaryCents)} / month · {e.shiftMinutes / 60} h shift</span>
            </div>
            <p className="text-xs text-slate-600">
              Daily {formatCents(e.rates.dailyCents)} · Hourly {formatHourly(e.rates.hourlyUnits)} · Overtime {formatCents(e.rates.overtimeNormalHourCents)}/h (1.5×), {formatCents(e.rates.overtimeRestHolidayHourCents)}/h (2×)
              · From {e.employmentStart}{e.employmentEnd ? ` to ${e.employmentEnd}` : ""}
            </p>
            {canEdit && editing !== e.id && (
              <div className="flex gap-2">
                <button className="btn" onClick={() => { setEditing(e.id); setAdding(false); }}>Edit</button>
                <button className="btn" onClick={() => toggleActive(e)}>{e.active ? "Deactivate" : "Reactivate"}</button>
              </div>
            )}
            {editing === e.id && <EmployeeForm initial={toForm(e)} existing={e} onDone={() => setEditing(null)} />}
          </div>
        ))}
      </div>
    </div>
  );
}
