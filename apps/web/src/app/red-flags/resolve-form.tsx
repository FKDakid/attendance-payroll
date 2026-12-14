"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function ResolveForm({ recordId }: { recordId: string }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(confirmed: boolean) {
    setBusy(true); setMsg("");
    const res = await fetch("/api/red-flags/resolve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ recordId, confirmed, evidenceNote: note }),
    });
    setBusy(false);
    if (res.ok) router.refresh(); else setMsg((await res.json()).message ?? "Could not save.");
  }
  return (
    <div className="space-y-2">
      <label className="label" htmlFor={`ev-${recordId}`}>Evidence (witness statement, task log, access record)</label>
      <textarea id={`ev-${recordId}`} className="input min-h-20" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" disabled={busy} onClick={() => send(true)}>Evidence confirms the shift was worked</button>
        <button className="btn" disabled={busy} onClick={() => send(false)}>Could not confirm</button>
        {msg && <span role="alert" className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
}
