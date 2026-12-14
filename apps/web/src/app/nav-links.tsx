"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

type Role = "EMPLOYEE" | "MANAGER" | "ADMINISTRATOR" | "OWNER" | "SYSTEM";

const base =
  "rounded-md px-2.5 py-1 text-sm font-medium transition-colors";
const idle = "text-slate-600 hover:bg-slate-100 hover:text-slate-900";
const active = "bg-slate-900 text-white";

export function NavLinks({ role, alertCount }: { role: Role; alertCount: number }) {
  const pathname = usePathname();
  const cls = (href: string) =>
    `${base} ${pathname === href || pathname.startsWith(href + "/") ? active : idle}`;

  if (role === "EMPLOYEE") {
    return (
      <nav className="flex flex-wrap items-center gap-1">
        <Link href="/my" className={cls("/my")}>My attendance</Link>
        <Link href="/my/leave" className={cls("/my/leave")}>My leave</Link>
      </nav>
    );
  }

  return (
    <nav className="flex flex-wrap items-center gap-1">
      <Link href="/register" className={cls("/register")}>Daily register</Link>
      <Link href="/leave" className={cls("/leave")}>Leave</Link>
      <Link href="/months" className={cls("/months")}>Payroll months</Link>
      <Link href="/employees" className={cls("/employees")}>Employees</Link>
      {(role === "ADMINISTRATOR" || role === "OWNER") && (
        <>
          <Link href="/reports" className={cls("/reports")}>Reports</Link>
          <Link href="/audit" className={cls("/audit")}>Audit log</Link>
        </>
      )}
      {role === "ADMINISTRATOR" && (
        <Link href="/users" className={cls("/users")}>Logins</Link>
      )}
      {role === "MANAGER" && (
        <Link href="/red-flags" className={cls("/red-flags")}>
          Red flags
          {alertCount > 0 && (
            <span className="ml-1.5 rounded-full bg-red-600 px-1.5 py-0.5 text-xs font-semibold text-white">
              {alertCount}
            </span>
          )}
        </Link>
      )}
    </nav>
  );
}