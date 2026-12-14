"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export type FileMeta = {
  id: string; kind: "ABSENCE_PROOF" | "OVERTIME_PROOF" | "RED_FLAG_EVIDENCE"; originalName: string; contentType: string;
  sizeBytes: number; onTime: boolean; verified: boolean; verifiedByName: string | null; lateAcceptReason: string | null; uploadedAt: string;
};
const KIND_LABEL = { ABSENCE_PROOF: "Absence / lateness proof", OVERTIME_PROOF: "Overtime proof", RED_FLAG_EVIDENCE: "Red Flag evidence" } as const;
const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function ProofFiles({ recordId, kinds, files, canEdit }: {
  recordId: string; kinds: (keyof typeof KIND_LABEL)[]; files: FileMeta[]; canEdit: boolean;
}) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [late, setLate] = useState<Record<string, string>>({});
  const [del, setDel] = useState<Record<string, string | undefined>>({});

  async function json(url: string, body: unknown) {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, j: await res.json().catch(() => ({})) };
  }
  async function upload(kind: string, file: File | undefined) {
    if (!file) return;
    setBusy(true); setMsg(null);
    const fd = new FormData();
    fd.set("recordId", recordId); fd.set("kind", kind); fd.set("file", file);
    const res = await fetch("/api/attachments", { method: "POST", body: fd });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    setMsg({ ok: res.ok, text: res.ok ? "Uploaded. It counts once you verify it." : j.message ?? "Upload failed." });
    if (res.ok) router.refresh();
  }
  async function view(id: string) {
    const res = await fetch(`/api/attachments/${id}/link`);
    const j = await res.json();
    if (res.ok) window.open(j.url, "_blank", "noopener"); else setMsg({ ok: false, text: j.message ?? "Could not open the file." });
  }
  async function verify(f: FileMeta, verified: boolean) {
    setBusy(true); setMsg(null);
    const { ok, j } = await json(`/api/attachments/${f.id}/verify`, { verified, lateAcceptReason: late[f.id] });
    setBusy(false);
    setMsg({ ok, text: ok ? (verified ? "File verified." : "File un-verified.") : j.message ?? "Failed." });
    if (ok) router.refresh();
  }
  async function remove(f: FileMeta) {
    setBusy(true); setMsg(null);
    const { ok, j } = await json(`/api/attachments/${f.id}/delete`, { reason: del[f.id] ?? "" });
    setBusy(false);
    setMsg({ ok, text: ok ? "File deleted." : j.message ?? "Failed." });
    if (ok) router.refresh();
  }

  return (
    <div className="space-y-3 sm:col-span-6">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Proof files</h3>
      {kinds.map((kind) => {
        const mine = files.filter((f) => f.kind === kind);
        return (
          <div key={kind} className="space-y-2 rounded-md border border-slate-200 bg-white p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{KIND_LABEL[kind]}</span>
              {canEdit && (
                <span className="ml-auto flex gap-2">
                  <label className="btn cursor-pointer">Take photo
                    <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy} onChange={(e) => { upload(kind, e.target.files?.[0]); e.target.value = ""; }} />
                  </label>
                  <label className="btn cursor-pointer">Choose file (JPG, PNG, PDF)
                    <input type="file" accept="image/jpeg,image/png,application/pdf" className="sr-only" disabled={busy} onChange={(e) => { upload(kind, e.target.files?.[0]); e.target.value = ""; }} />
                  </label>
                </span>
              )}
            </div>
            {mine.length === 0 && <p className="text-xs text-slate-500">No files yet.</p>}
            {mine.map((f) => (
              <div key={f.id} className="space-y-1 border-t border-slate-100 pt-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{f.originalName}</span>
                  <span className="text-xs text-slate-500">{kb(f.sizeBytes)}</span>
                  <span className={`badge ${f.verified ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-slate-100 text-slate-700 ring-slate-300"}`}>{f.verified ? `Verified by ${f.verifiedByName}` : "Not verified"}</span>
                  {!f.onTime && <span className="badge bg-amber-50 text-amber-800 ring-amber-200">Uploaded after deadline</span>}
                  <span className="ml-auto flex flex-wrap gap-2">
                    <button className="btn" onClick={() => view(f.id)}>View</button>
                    {canEdit && <button className="btn" disabled={busy || (!f.verified && !f.onTime && !(late[f.id] ?? "").trim())} onClick={() => verify(f, !f.verified)}>{f.verified ? "Un-verify" : "Verify"}</button>}
                    {canEdit && del[f.id] === undefined && <button className="btn" onClick={() => setDel({ ...del, [f.id]: "" })}>Delete</button>}
                  </span>
                </div>
                {f.lateAcceptReason && <p className="text-xs text-slate-600">Late file accepted: “{f.lateAcceptReason}”</p>}
                {canEdit && !f.onTime && !f.verified && (
                  <input className="input" placeholder="Reason for accepting a late file (required to verify)" value={late[f.id] ?? ""} onChange={(e) => setLate({ ...late, [f.id]: e.target.value })} />
                )}
                {del[f.id] !== undefined && (
                  <div className="flex gap-2">
                    <input className="input" placeholder="Why is this file being deleted?" value={del[f.id]} onChange={(e) => setDel({ ...del, [f.id]: e.target.value })} />
                    <button className="btn" disabled={busy} onClick={() => remove(f)}>Delete file</button>
                    <button className="btn" onClick={() => setDel({ ...del, [f.id]: undefined })}>Keep</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
      {msg && <p role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
    </div>
  );
}
