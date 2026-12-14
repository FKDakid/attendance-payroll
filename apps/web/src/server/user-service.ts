import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { employees, users } from "../db/schema";
import { writeAudit } from "./audit";
import { hashPassword } from "./auth-core";
import type { Actor } from "./common";
import { DomainError } from "./errors";

const bad = (m: string) => new DomainError("VALIDATION", m);
function assertAdmin(actor: Actor) {
  if (actor.role !== "ADMINISTRATOR") throw new DomainError("FORBIDDEN", "Only an Administrator can manage logins.");
}
const Password = z.string().min(10, "The password must be at least 10 characters").max(200);

const CreateUser = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  fullName: z.string().trim().min(2, "Full name is required").max(120),
  role: z.enum(["MANAGER", "EMPLOYEE", "ADMINISTRATOR", "OWNER"]),
  employeeId: z.string().uuid().nullish(),
  password: Password,
});

/** Never returns password hashes. */
export async function listUsers(db: Db, actor: Actor) {
  assertAdmin(actor);
  const rows = await db.select({
    id: users.id, email: users.email, fullName: users.fullName, role: users.role, active: users.active,
    employeeId: users.employeeId, staffNumber: employees.staffNumber,
  }).from(users).leftJoin(employees, eq(employees.id, users.employeeId)).orderBy(asc(users.role), asc(users.fullName));
  return rows;
}

export async function createUser(db: Db, actor: Actor, raw: z.input<typeof CreateUser>) {
  assertAdmin(actor);
  const v = CreateUser.parse(raw);
  if (v.role === "EMPLOYEE") {
    if (!v.employeeId) throw bad("Choose which employee this login belongs to.");
    const [e] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, v.employeeId));
    if (!e) throw bad("That employee does not exist.");
    const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.employeeId, v.employeeId));
    if (taken) throw bad("That employee already has a login.");
  } else if (v.employeeId) throw bad("Only Employee logins are linked to an employee record.");
  const [dupe] = await db.select({ id: users.id }).from(users).where(eq(users.email, v.email));
  if (dupe) throw bad("A login with that email already exists.");
  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [row] = await tx.insert(users).values({
      email: v.email, fullName: v.fullName, role: v.role, employeeId: v.employeeId ?? null, passwordHash: hashPassword(v.password),
    }).returning({ id: users.id, email: users.email, fullName: users.fullName, role: users.role });
    await writeAudit(tx, actor, "USER_CREATED", "user", row!.id, null, row);
    return row!;
  });
}

/** Also signs the person out everywhere by bumping their token version (NFR-7). */
export async function resetPassword(db: Db, actor: Actor, userId: string, newPassword: string) {
  assertAdmin(actor);
  const pw = Password.parse(newPassword);
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new DomainError("NOT_FOUND", "Login not found.");
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    await tx.update(users).set({ passwordHash: hashPassword(pw), tokenVersion: u.tokenVersion + 1 }).where(eq(users.id, userId));
    await writeAudit(tx, actor, "USER_PASSWORD_RESET", "user", userId, null, { email: u.email });
  });
}

/** Deactivating signs the person out. You cannot lock yourself out, nor remove the last active Administrator. */
export async function setUserActive(db: Db, actor: Actor, userId: string, active: boolean) {
  assertAdmin(actor);
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new DomainError("NOT_FOUND", "Login not found.");
  if (!active) {
    if (u.id === actor.id) throw bad("You cannot deactivate your own login.");
    if (u.role === "ADMINISTRATOR") {
      const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.role, "ADMINISTRATOR"), eq(users.active, true)));
      if (admins.length <= 1) throw bad("This is the last active Administrator.");
    }
  }
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    await tx.update(users).set({ active, tokenVersion: u.tokenVersion + 1 }).where(eq(users.id, userId));
    await writeAudit(tx, actor, active ? "USER_ACTIVATED" : "USER_DEACTIVATED", "user", userId, { active: u.active }, { active });
  });
}
