import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { employees } from "@/db/schema";
import { listUsers } from "@/server/user-service";
import { requireActor } from "@/server/session";
import { UserManager } from "./user-manager";

export default async function UsersPage() {
  const actor = await requireActor();
  if (actor.role !== "ADMINISTRATOR") redirect("/");
  const db = getDb();
  const users = JSON.parse(JSON.stringify(await listUsers(db, actor)));
  const staff = (await db.select().from(employees)).filter((e) => e.active).map((e) => ({ id: e.id, name: `${e.firstName} ${e.surname}`, staffNumber: e.staffNumber }));
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Logins</h1>
        <p className="max-w-3xl text-sm text-slate-600">Create logins for managers, employees, administrators and owners. Give people their temporary password in person; resetting a password or deactivating a login signs that person out everywhere.</p>
      </div>
      <UserManager users={users} staff={staff} />
    </div>
  );
}
