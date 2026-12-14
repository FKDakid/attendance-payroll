/**
 * Sample data for local development ONLY. Creates three staff logins and a few employees.
 * Passwords come from SEED_PASSWORD (default below). Never use the default outside your own machine.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { hashPassword } from "../server/auth-core";
import { employees, holidays, users } from "./schema";

const password = process.env.SEED_PASSWORD ?? "ChangeMe-Dev-1!";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle(pool);

const emps = await db.insert(employees).values([
  { staffNumber: "S001", firstName: "Thandi", surname: "Dlamini", department: "Operations", jobTitle: "Driver", employmentStart: "2025-01-01", monthlySalaryCents: 450_000 },
  { staffNumber: "S002", firstName: "Sipho", middleName: "J", surname: "Nkosi", department: "Operations", jobTitle: "Loader", employmentStart: "2025-03-01", monthlySalaryCents: 350_000 },
  { staffNumber: "S003", firstName: "Nomsa", surname: "Mamba", department: "Admin", jobTitle: "Clerk", employmentStart: "2025-06-01", shiftMinutes: 450, monthlySalaryCents: 520_000 },
]).onConflictDoNothing().returning();

await db.insert(users).values([
  { email: "manager@example.sz", fullName: "Mandla Manager", role: "MANAGER", passwordHash: hashPassword(password) },
  { email: "admin@example.sz", fullName: "Ayanda Admin", role: "ADMINISTRATOR", passwordHash: hashPassword(password) },
  { email: "owner@example.sz", fullName: "Olwethu Owner", role: "OWNER", passwordHash: hashPassword(password) },
  ...(emps[0] ? [{ email: "thandi@example.sz", fullName: "Thandi Dlamini", role: "EMPLOYEE" as const, employeeId: emps[0].id, passwordHash: hashPassword(password) }] : []),
]).onConflictDoNothing();

// SAMPLE holiday dates. The administrator must maintain the real Eswatini calendar (FR-1.6).
await db.insert(holidays).values([
  { date: "2026-12-25", name: "Christmas Day (sample)" },
  { date: "2026-12-26", name: "Boxing Day (sample)" },
  { date: "2027-01-01", name: "New Year's Day (sample)" },
]).onConflictDoNothing();

console.log(`Seeded. Log in as manager@example.sz / ${password}`);
await pool.end();
