import type { Metadata } from "next"; 
import "./globals.css";
import { getDb } from "@/db/client";
import { listOpenAlerts } from "@/server/attendance-service";
import { currentActor } from "@/server/session";
import { LogoutButton } from "./logout-button";
import { SyncIndicator, SyncProvider } from "./sync-provider";
import { NavLinks } from "./nav-links";

export const metadata: Metadata = { title: "Attendance & Payroll" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const alertCount = actor?.role === "MANAGER" ? (await listOpenAlerts(getDb(), actor)).length : 0;
  const shell = (
    <>
        <header className="border-b print:hidden border-slate-200 bg-white">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
            <span className="font-semibold">Attendance &amp; Payroll</span>
            {actor && <NavLinks role={actor.role} alertCount={alertCount} />}
            <div className="ml-auto flex items-center gap-3 text-sm text-slate-600">
              {actor?.role === "MANAGER" && <SyncIndicator />}
              {actor && <><span >{actor.fullName} · {actor.role.toLowerCase()}</span><LogoutButton /></>}
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </>
  );
  return (
  <html lang="en">
    <body className="min-h-screen overflow-x-hidden bg-slate-50 text-slate-900 antialiased">
      <SyncProvider userId={actor?.id ?? ""}>{shell}</SyncProvider>
    </body>
  </html>
);
}
