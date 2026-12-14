import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listEmployees } from "@/server/employee-service";
import { requireActor } from "@/server/session";
import { EmployeeManager } from "./employee-manager";

export default async function EmployeesPage() {
  const actor = await requireActor();
  if (!["MANAGER", "ADMINISTRATOR", "OWNER"].includes(actor.role)) redirect("/");
  const list = JSON.parse(JSON.stringify(await listEmployees(getDb(), actor, { includeInactive: true })));
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Employees</h1>
        <p className="max-w-3xl text-sm text-slate-600">
          Each employee has their own monthly salary. The daily rate is the salary divided by 25, and the hourly rate is the daily rate divided by the shift length.
          Pay changes apply to payroll months that are not yet locked. Salaries are visible to Managers, Administrators and Owners.
        </p>
      </div>
      <EmployeeManager initial={list} canEdit={actor.role !== "OWNER"} />
    </div>
  );
}
