"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type U = { id: string; email: string; fullName: string; role: string; active: boolean; staffNumber: string | null };
const ROLES = ["MANAGER", "EMPLOYEE", "ADMINISTRATOR", "OWNER"];
const suggest = () => { const a = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; return Array.from(crypto.getRandomValues(new Uint32Array(14)), (n) => a[n % a.length]).join(""); };

export function UserManager({ users, staff }: { users: U[]; staff: { id: string; name: string; staffNumber: string }[] }) {
  const router = useRouter();
  const [f, setF] = useState({ email: "", fullName: "", role: "MANAGER", employeeId: "", password: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reset, setReset] = useState<Record<string, string | undefined>>({});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  async function call(url: string, method: string, body: unknown, ok: string) {
    setMsg(null);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    setMsg({ ok: res.ok, text: res.ok ? ok : j.message ?? "Failed." });
    if (res.ok) router.refresh();
    return res.ok;
  }
  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="font-medium">New login</h2>
        <div className="grid gap-3 sm:grid-cols-6">
          <div className="sm:col-span-2"><label className="label">Full name</label><input className="input" value={f.fullName} onChange={set("fullName")} /></div>
          <div className="sm:col-span-2"><label className="label">Email (used to sign in)</label><input className="input" type="email" value={f.email} onChange={set("email")} /></div>
          <div><label className="label">Role</label><select className="input" value={f.role} onChange={set("role")}>{ROLES.map((r) => <option key={r} value={r}>{r[0] + r.slice(1).toLowerCase()}</option>)}</select></div>
          {f.role === "EMPLOYEE" && (
            <div><label className="label">Employee</label>
              <select className="input" value={f.employeeId} onChange={set("employeeId")}><option value="">Choose…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.staffNumber})</option>)}</select>
            </div>
          )}
          <div className="sm:col-span-3"><label className="label">Temporary password (10+ characters)</label>
            <div className="flex gap-2"><input className="input font-mono" value={f.password} onChange={set("password")} /><button className="btn" type="button" onClick={() => setF({ ...f, password: suggest() })}>Generate</button></div>
          </div>
        </div>
        <button className="btn btn-primary" onClick={async () => { if (await call("/api/users", "POST", { ...f, employeeId: f.employeeId || null }, `Login created. Give ${f.email} the temporary password.`)) setF({ ...f, email: "", fullName: "", password: "", employeeId: "" }); }}>Create login</button>
      </section>
      {msg && <p role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
        {users.map((u) => (
          <div key={u.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-medium">{u.fullName}</span><span className="text-sm text-slate-600">{u.email}</span>
              <span className="badge bg-slate-100 text-slate-700 ring-slate-300">{u.role[0] + u.role.slice(1).toLowerCase()}{u.staffNumber ? ` · ${u.staffNumber}` : ""}</span>
              {!u.active && <span className="badge bg-red-50 text-red-800 ring-red-200">Deactivated</span>}
              <span className="ml-auto flex gap-2">
                {reset[u.id] === undefined && <button className="btn" onClick={() => setReset({ ...reset, [u.id]: "" })}>Reset password</button>}
                <button className="btn" onClick={() => call(`/api/users/${u.id}/active`, "POST", { active: !u.active }, u.active ? "Login deactivated." : "Login reactivated.")}>{u.active ? "Deactivate" : "Reactivate"}</button>
              </span>
            </div>
            {reset[u.id] !== undefined && (
              <div className="flex gap-2">
                <input className="input font-mono" placeholder="New temporary password (10+ characters)" value={reset[u.id]} onChange={(e) => setReset({ ...reset, [u.id]: e.target.value })} />
                <button className="btn" onClick={() => setReset({ ...reset, [u.id]: suggest() })}>Generate</button>
                <button className="btn btn-primary" onClick={async () => { if (await call(`/api/users/${u.id}/password`, "POST", { password: reset[u.id] }, "Password reset; that person is signed out.")) setReset({ ...reset, [u.id]: undefined }); }}>Save</button>
                <button className="btn" onClick={() => setReset({ ...reset, [u.id]: undefined })}>Cancel</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
