"use client";
import { formatCents } from "attendance-payroll-engine";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useSync } from "../sync-provider";
import { ProofFiles, type FileMeta } from "./proof-files";
import { FLOW_STYLE, STATUS_LABEL, STATUS_STYLE, fromIso, toIso } from "@/lib/time";

type Rec = {
  id: string; status: string; workflowState: string; version: number;
  timeInAt: string | null; timeOutAt: string | null;
  absenceReason: string | null; absenceProofNote: string | null; proofVerified: boolean;
  overtimeReason: string | null; overtimeProofNote: string | null; overtimeProofVerified: boolean;
  redFlagEvidenceNote: string | null; redFlagEvidenceVerified: boolean;
};
type Preview = {
  deductionCents: number; overtimePayCents: number; provisionalDeductionCents: number;
  verifiedOvertimeMinutes: number; rejectedOvertimeMinutes: number; pending: string[]; issues: string[];
};
type Line = { rates: { hourlyUnits: number; dailyCents: number }; attachments: FileMeta[]; onLeavePlan: boolean; employee: { id: string; staffNumber: string; jobTitle: string; department: string }; name: string; record: Rec | null; preview: Preview | null; proofDeadline: string };

async function call(method: string, url: string, body: unknown) {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json };
}
function describeError(json: any): string {
  const detail = Array.isArray(json.details)
    ? " " + json.details.map((d: any) => d.name ? `${d.name}${d.problems ? ": " + d.problems.join(" ") : ""}` : "").filter(Boolean).join("; ")
    : "";
  return (json.message ?? "Something went wrong.") + detail;
}

export function DayActions({ date, counts }: { date: string; counts: Record<string, number> }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(url: string, label: string) {
    setBusy(true); setMsg(null);
    const { ok, json } = await call("POST", url, { date });
    setBusy(false);
    setMsg({ ok, text: ok ? `${label}: ${json.submitted ?? json.verified} record(s).` : describeError(json) });
    if (ok) router.refresh();
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {msg && <span role="status" className={msg.ok ? "text-emerald-700" : "max-w-md text-red-700"}>{msg.text}</span>}
      <button className="btn" disabled={busy || counts.DRAFT === 0} onClick={() => run("/api/attendance/submit-day", "Submitted")}>Submit day</button>
      <button className="btn btn-primary" disabled={busy || counts.SUBMITTED === 0} onClick={() => run("/api/attendance/verify-day", "Verified")}>Verify day</button>
    </div>
  );
}

export function RegisterRow({ date, dayType, line, canEdit: canMark }: { date: string; dayType: string; line: Line; canEdit: boolean }) {
  const router = useRouter();
  const { submitAttendance } = useSync();
  const canEdit = canMark && !line.onLeavePlan;
  const r = line.record;
  const tin = fromIso(r?.timeInAt, date), tout = fromIso(r?.timeOutAt, date);
  const workedDay = dayType === "WORKING_DAY";
  const [status, setStatus] = useState(r && ["HALF_DAY", "LEAVE", "EXCUSED_ABSENCE", "UNEXCUSED_ABSENCE"].includes(r.status) ? r.status : "PRESENT");
  const [timeIn, setTimeIn] = useState(tin.hhmm);
  const [timeOut, setTimeOut] = useState(tout.hhmm);
  const [nextDay, setNextDay] = useState(tout.nextDay);
  const [f, setF] = useState({
    absenceReason: r?.absenceReason ?? "", absenceProofNote: r?.absenceProofNote ?? "",
    overtimeReason: r?.overtimeReason ?? "", overtimeProofNote: r?.overtimeProofNote ?? "", reason: "",
  });
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const absence = ["EXCUSED_ABSENCE", "UNEXCUSED_ABSENCE", "LEAVE"].includes(status);
  const locked = r && r.workflowState !== "DRAFT";
  // After 08:30 the system marks the day Late, so ask for the reason straight away (it can be "No reason given").
  const isLate = !absence && /^\d{2}:\d{2}$/.test(timeIn) && timeIn > "08:30";
  const p = line.preview;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function save() {
    setBusy(true); setMsg(null);
    const out = await submitAttendance({
      employeeId: line.employee.id, date, status,
      baseVersion: r?.version ?? 0,
      timeInAt: absence ? null : toIso(date, timeIn),
      timeOutAt: absence ? null : toIso(date, timeOut, nextDay),
      absenceReason: f.absenceReason, absenceProofNote: f.absenceProofNote,
      overtimeReason: f.overtimeReason, overtimeProofNote: f.overtimeProofNote,
      deviceTimestamp: new Date().toISOString(), reason: f.reason || null,
    });
    setBusy(false);
    if (out.kind === "saved") { setMsg({ ok: true, text: "Saved." }); setF((x) => ({ ...x, reason: "" })); router.refresh(); }
    else if (out.kind === "queued") { setMsg({ ok: true, text: "Saved on this device. It uploads automatically when you are online (see the sync indicator)." }); setF((x) => ({ ...x, reason: "" })); }
    else setMsg({ ok: false, text: out.message });
  }
  async function verifyProof(kind: "ABSENCE" | "OVERTIME", verified: boolean) {
    setBusy(true); setMsg(null);
    const { ok, json } = await call("POST", "/api/proof/verify", { recordId: r!.id, kind, verified });
    setBusy(false);
    setMsg({ ok, text: ok ? `Proof ${verified ? "verified" : "un-verified"}.` : describeError(json) });
    if (ok) router.refresh();
  }

  return (
    <details className="group" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-slate-50">
        <div className="min-w-48">
          <div className="font-medium">{line.name}</div>
          <div className="text-xs text-slate-500">{line.employee.staffNumber} · {line.employee.jobTitle} · E{(line.rates.hourlyUnits / 10_000).toFixed(2)}/h</div>
        </div>
        {r ? (
          <>
            <span className={`badge ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
            <span className="text-sm tabular-nums text-slate-700">{tin.hhmm || "—"} → {tout.hhmm ? tout.hhmm + (tout.nextDay ? " (+1)" : "") : "—"}</span>
          </>
        ) : <span className="text-sm text-slate-500">No record yet</span>}
        <span className={`badge ml-auto ${FLOW_STYLE[r?.workflowState ?? "MISSING"]}`}>{r ? r.workflowState[0] + r.workflowState.slice(1).toLowerCase() : "Not marked"}{r && r.version > 1 ? ` · v${r.version}` : ""}</span>
      </summary>

      <div className="space-y-4 border-t border-slate-100 bg-slate-50/60 px-4 py-4">
        {p && (p.deductionCents > 0 || p.provisionalDeductionCents > 0 || p.overtimePayCents > 0 || p.rejectedOvertimeMinutes > 0 || p.issues.length > 0) && (
          <ul className="flex flex-wrap gap-2 text-xs">
            {p.deductionCents > 0 && <li className="badge bg-red-50 text-red-800 ring-red-200">Deduction {formatCents(p.deductionCents)}</li>}
            {p.provisionalDeductionCents > 0 && <li className="badge bg-amber-50 text-amber-800 ring-amber-200">At risk {formatCents(p.provisionalDeductionCents)} if unresolved</li>}
            {p.overtimePayCents > 0 && <li className="badge bg-emerald-50 text-emerald-800 ring-emerald-200">Verified overtime {formatCents(p.overtimePayCents)}</li>}
            {p.rejectedOvertimeMinutes > 0 && <li className="badge bg-amber-50 text-amber-800 ring-amber-200">{p.rejectedOvertimeMinutes} min overtime not counted (needs reason + verified proof)</li>}
            {p.issues.map((i) => <li key={i} className="badge bg-red-50 text-red-800 ring-red-200">{i.replaceAll("_", " ").toLowerCase()}</li>)}
          </ul>
        )}
        {r?.status === "RED_FLAG" && (
          <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
            No clock-off recorded. Add the Time Out below if known, or record the investigation on the <a className="underline" href="/red-flags">Red flags</a> page.
            Evidence is due by {new Date(line.proofDeadline).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" })}.
            {r.redFlagEvidenceNote && <> Latest note: “{r.redFlagEvidenceNote}” ({r.redFlagEvidenceVerified ? "confirmed" : "not confirmed"}).</>}
          </p>
        )}

        {canEdit ? (
          <div className="grid gap-3 sm:grid-cols-6">
            <div className="sm:col-span-2">
              <label className="label">Status</label>
              <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} disabled={!workedDay}>
                <option value="PRESENT">Present (Late is set automatically after 08:30)</option>
                <option value="HALF_DAY">Half-Day</option>
                <option value="EXCUSED_ABSENCE">Excused Absence</option>
                <option value="UNEXCUSED_ABSENCE">Unexcused Absence</option>
              </select>
            </div>
            {!absence && (
              <>
                <div><label className="label">Time In</label><input type="time" className="input" value={timeIn} onChange={(e) => setTimeIn(e.target.value)} /></div>
                <div><label className="label">Time Out</label><input type="time" className="input" value={timeOut} onChange={(e) => setTimeOut(e.target.value)} /></div>
                <label className="flex items-end gap-2 pb-2 text-xs text-slate-600" title="Tick for a night shift where the Time Out is after midnight. The shift still belongs to the day it started."><input type="checkbox" checked={nextDay} onChange={(e) => setNextDay(e.target.checked)} /> Time Out is after midnight (night shift)</label>
              </>
            )}
            {(absence || status === "HALF_DAY" || isLate || r?.status === "LATE") && (
              <>
                <div className="sm:col-span-3"><label className="label">Reason {isLate && "(late arrival: write \"No reason given\" if none was given)"}</label><input className="input" value={f.absenceReason} onChange={set("absenceReason")} placeholder="Specific reason" /></div>
                <div className="sm:col-span-3">
                  <label className="label">Proof seen (optional note, e.g. physical sick note). Upload the file below after saving.</label>
                  <input className="input" value={f.absenceProofNote} onChange={set("absenceProofNote")} placeholder="e.g. Sick note, Dr Mamba, ref 123" />
                </div>
              </>
            )}
            {!absence && (
              <>
                <div className="sm:col-span-3"><label className="label">Overtime reason (if any)</label><input className="input" value={f.overtimeReason} onChange={set("overtimeReason")} /></div>
                <div className="sm:col-span-3"><label className="label">Overtime proof (task sheet, work order, approval form)</label><input className="input" value={f.overtimeProofNote} onChange={set("overtimeProofNote")} /></div>
              </>
            )}
            {locked && (
              <div className="sm:col-span-6">
                <label className="label">Reason for change (required: this record is {r!.workflowState.toLowerCase()})</label>
                <input className="input" value={f.reason} onChange={set("reason")} />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 sm:col-span-6">
              <button className="btn btn-primary" disabled={busy} onClick={save}>{r ? "Save changes" : "Save as draft"}</button>
              {r && (r.absenceReason || r.absenceProofNote) && r.status !== "PRESENT" && (
                <button className="btn" disabled={busy} onClick={() => verifyProof("ABSENCE", !r.proofVerified)}>{r.proofVerified ? "Un-verify absence proof" : "Verify absence proof"}</button>
              )}
              {r && r.overtimeReason && r.overtimeProofNote && (
                <button className="btn" disabled={busy} onClick={() => verifyProof("OVERTIME", !r.overtimeProofVerified)}>{r.overtimeProofVerified ? "Un-verify overtime proof" : "Verify overtime proof"}</button>
              )}
              {msg && <span role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</span>}
            </div>
          </div>
        ) : line.onLeavePlan ? (
          <p className="text-sm text-slate-700">Confirmed leave day: paid at the daily rate and does not change the monthly salary. The block’s dates are locked once it has started. Manage it on the <a className="underline" href="/leave">Leave</a> page.</p>
        ) : <p className="text-sm text-slate-600">Read-only. Only Managers can mark attendance.</p>}
        {r && (() => {
          const kinds: ("ABSENCE_PROOF" | "OVERTIME_PROOF" | "RED_FLAG_EVIDENCE")[] = [];
          if (!["PRESENT", "LEAVE"].includes(r.status)) kinds.push("ABSENCE_PROOF");
          if (r.timeOutAt) kinds.push("OVERTIME_PROOF");
          if (r.status === "RED_FLAG") kinds.push("RED_FLAG_EVIDENCE");
          return kinds.length ? <ProofFiles recordId={r.id} kinds={kinds} files={line.attachments} canEdit={canMark} /> : null;
        })()}
        {r && <p className="text-xs"><a className="underline" href={`/records/${r.id}`}>View history of this record</a></p>}
      </div>
    </details>
  );
}
