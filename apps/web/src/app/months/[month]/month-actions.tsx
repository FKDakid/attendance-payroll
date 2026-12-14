"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function MonthActions({ month, state, blockers, role }: { month: string; state: string; blockers: string[]; role: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reason, setReason] = useState("");
  const [reopening, setReopening] = useState(false);
  const [busy, setBusy] = useState(false);
  const canReopen = role === "ADMINISTRATOR" || role === "OWNER";

  async function move(to: string, why?: string) {
    setBusy(true); setMsg(null);
    const res = await fetch(`/api/months/${month}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to, reason: why }) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok) { setReopening(false); setReason(""); router.refresh(); } else setMsg({ ok: false, text: j.message ?? "Failed." });
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {msg && <span role="alert" className="max-w-md text-sm text-red-700">{msg.text}</span>}
      {state === "OPEN" && <button className="btn btn-primary" disabled={busy} onClick={() => move("REVIEW")}>Start review</button>}
      {state === "REVIEW" && (
        <>
          <button className="btn" disabled={busy} onClick={() => move("OPEN")}>Back to Open</button>
          <button className="btn btn-primary" disabled={busy || blockers.length > 0} title={blockers.join(" ")} onClick={() => confirm(`Lock ${month}? Figures will be frozen and leave awards credited.`) && move("LOCKED")}>Lock month</button>
          {blockers.length > 0 && <span className="w-full text-right text-xs text-amber-800">{blockers.join(" ")}</span>}
        </>
      )}
      {(state === "LOCKED" || state === "EXPORTED") && (
        <>
          <button className="btn" onClick={() => window.print()}>Print / save as PDF</button>
          {canReopen && (
            <form method="post" action={`/api/months/${month}/export`}><button className="btn btn-primary">{state === "EXPORTED" ? "Download payroll CSV again" : "Export payroll CSV"}</button></form>
          )}
          {canReopen && !reopening && <button className="btn" onClick={() => setReopening(true)}>Reopen…</button>}
          {reopening && (
            <span className="flex items-center gap-2">
              <input className="input w-72" placeholder="Reason for reopening (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn btn-primary" disabled={busy || !reason.trim()} onClick={() => move("REVIEW", reason)}>Reopen</button>
              <button className="btn" onClick={() => setReopening(false)}>Cancel</button>
            </span>
          )}
        </>
      )}
      {state !== "LOCKED" && state !== "EXPORTED" && <button className="btn" onClick={() => window.print()}>Print / save as PDF</button>}
    </div>
  );
}
