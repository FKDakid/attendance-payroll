import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getMyAttendance } from "@/server/attendance-service";
import { getMyAttachmentSummary } from "@/server/attachment-service";
import { requireActor } from "@/server/session";
import { STATUS_LABEL, STATUS_STYLE, FLOW_STYLE, fromIso } from "@/lib/time";

export default async function MyAttendance() {
  const actor = await requireActor();
  if (actor.role !== "EMPLOYEE") redirect("/register");
  const to = new Date(Date.now() + 120 * 60_000).toISOString().slice(0, 10);
  const from = new Date(Date.now() + 120 * 60_000 - 62 * 86_400_000).toISOString().slice(0, 10);
  const rows = await getMyAttendance(getDb(), actor, from, to);
  const proof = await getMyAttachmentSummary(getDb(), actor, rows.map((r) => r.id));
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">My attendance</h1>
        <p className="text-sm text-slate-600">Last two months. Records appear here once your manager has submitted them. Read-only.</p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-600"><tr><th className="p-3">Date</th><th>Status</th><th>In</th><th>Out</th><th>Record</th><th>Proof</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 && <tr><td colSpan={6} className="p-4 text-slate-600">Nothing to show yet.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="p-3 tabular-nums">{r.date}</td>
                <td><span className={`badge ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span></td>
                <td className="tabular-nums">{fromIso(r.timeInAt?.toISOString(), r.date).hhmm || "—"}</td>
                <td className="tabular-nums">{fromIso(r.timeOutAt?.toISOString(), r.date).hhmm || "—"}</td>
                <td><span className={`badge ${FLOW_STYLE[r.workflowState]}`}>{r.workflowState[0] + r.workflowState.slice(1).toLowerCase()}</span></td>
                <td className="text-xs text-slate-600">{proof[r.id] ? `${proof[r.id]!.files} file(s), ${proof[r.id]!.verified} verified` : r.proofVerified || r.overtimeProofVerified ? "Verified" : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
