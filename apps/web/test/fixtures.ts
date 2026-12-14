import type { Db } from "../src/db/client";
import { employees, holidays, users } from "../src/db/schema";
import type { Actor } from "../src/server/common";
import { makeTestDb } from "./testdb";

/** ISO instant (UTC) for a SAST wall-clock time on a date. "26:00" means 02:00 the next day. */
export function at(date: string, hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(Date.parse(`${date}T00:00:00Z`) + ((h! * 60 + m!) - 120) * 60_000).toISOString();
}
/** `now` as a SAST wall-clock moment. */
export const nowAt = (date: string, hhmm: string) => new Date(at(date, hhmm));

export interface World {
  db: Db;
  manager: Actor;
  admin: Actor;
  employeeActor: Actor;
  otherEmployeeActor: Actor;
  alice: { id: string };
  bob: { id: string };
}

// 2026-03-02 is a Monday. 2026-03-01 is a Sunday. 2026-03-10 (Tuesday) is a sample public holiday.
export async function makeWorld(): Promise<World> {
  const db = await makeTestDb();
  const [alice, bob] = await db.insert(employees).values([
    { staffNumber: "S001", firstName: "Alice", surname: "Dlamini", department: "Ops", jobTitle: "Driver", employmentStart: "2025-01-01" },
    { staffNumber: "S002", firstName: "Bob", surname: "Nkosi", department: "Ops", jobTitle: "Loader", employmentStart: "2025-01-01" },
  ]).returning();
  const [m, a, ue, uo] = await db.insert(users).values([
    { email: "m@x.sz", fullName: "Mary Manager", role: "MANAGER", passwordHash: "x" },
    { email: "a@x.sz", fullName: "Adam Admin", role: "ADMINISTRATOR", passwordHash: "x" },
    { email: "alice@x.sz", fullName: "Alice Dlamini", role: "EMPLOYEE", employeeId: alice!.id, passwordHash: "x" },
    { email: "bob@x.sz", fullName: "Bob Nkosi", role: "EMPLOYEE", employeeId: bob!.id, passwordHash: "x" },
  ]).returning();
  await db.insert(holidays).values({ date: "2026-03-10", name: "Sample holiday" });
  return {
    db,
    manager: { id: m!.id, fullName: m!.fullName, role: "MANAGER" },
    admin: { id: a!.id, fullName: a!.fullName, role: "ADMINISTRATOR" },
    employeeActor: { id: ue!.id, fullName: ue!.fullName, role: "EMPLOYEE", employeeId: alice!.id },
    otherEmployeeActor: { id: uo!.id, fullName: uo!.fullName, role: "EMPLOYEE", employeeId: bob!.id },
    alice: { id: alice!.id },
    bob: { id: bob!.id },
  };
}
