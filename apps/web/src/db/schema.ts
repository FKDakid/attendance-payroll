import { sql } from "drizzle-orm";
import {
  bigserial, boolean, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["MANAGER", "EMPLOYEE", "ADMINISTRATOR", "OWNER"]);
export const dayTypeEnum = pgEnum("day_type", ["WORKING_DAY", "REST_DAY", "PUBLIC_HOLIDAY"]);
export const statusEnum = pgEnum("attendance_status", [
  "PRESENT", "LATE", "HALF_DAY", "RED_FLAG", "LEAVE", "EXCUSED_ABSENCE", "UNEXCUSED_ABSENCE",
]);
export const workflowEnum = pgEnum("workflow_state", ["DRAFT", "SUBMITTED", "VERIFIED"]);
export const sourceEnum = pgEnum("clock_source", ["MANAGER", "SELF", "DEVICE"]);
export const leavePlanStatusEnum = pgEnum("leave_plan_status", ["PLANNED", "CONFIRMED", "COMPLETED", "CANCELLED", "EXPIRED"]);
export const leaveLedgerKindEnum = pgEnum("leave_ledger_kind", ["AWARD", "TAKEN", "PAYOUT", "ADJUSTMENT"]);
export const attachmentKindEnum = pgEnum("attachment_kind", ["ABSENCE_PROOF", "OVERTIME_PROOF", "RED_FLAG_EVIDENCE"]);
export const monthStateEnum = pgEnum("month_state", ["OPEN", "REVIEW", "LOCKED", "EXPORTED"]);

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    staffNumber: text("staff_number").notNull(),
    firstName: text("first_name").notNull(),
    middleName: text("middle_name"),
    surname: text("surname").notNull(),
    department: text("department").notNull(),
    jobTitle: text("job_title").notNull(),
    /** Overrides the configured baseline when set. Integer cents (FR-3.7). */
    monthlySalaryCents: integer("monthly_salary_cents"),
    /** 450, 480 or 540 (FR-3.6). */
    shiftMinutes: integer("shift_minutes").notNull().default(480),
    employmentStart: date("employment_start", { mode: "string" }).notNull(),
    employmentEnd: date("employment_end", { mode: "string" }),
    active: boolean("active").notNull().default(true),
  },
  (t) => [uniqueIndex("employees_staff_number_uq").on(t.staffNumber)],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    staffNumber: text("staff_number"),
    role: roleEnum("role").notNull(),
    /** Set for Employee logins so they can read their own records (NFR-5). */
    employeeId: uuid("employee_id").references(() => employees.id),
    passwordHash: text("password_hash").notNull(),
    /** Bump to sign a user out everywhere (NFR-7 remote sign-out). */
    tokenVersion: integer("token_version").notNull().default(0),
    active: boolean("active").notNull().default(true),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email)],
);

export const holidays = pgTable("holidays", {
  date: date("date", { mode: "string" }).primaryKey(),
  name: text("name").notNull(),
});

export const payrollMonths = pgTable("payroll_months", {
  month: text("month").primaryKey(), // 'YYYY-MM'
  state: monthStateEnum("state").notNull().default("OPEN"),
  /** How many times this month has been locked. Each lock freezes a fresh set of snapshots. */
  lockSeq: integer("lock_seq").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const attendanceRecords = pgTable(
  "attendance_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id").notNull().references(() => employees.id),
    date: date("date", { mode: "string" }).notNull(),
    dayType: dayTypeEnum("day_type").notNull(),
    status: statusEnum("status").notNull(),
    /** UTC instants (NFR-16). The engine converts to SAST minutes. */
    timeInAt: timestamp("time_in_at", { withTimezone: true }),
    timeInSource: sourceEnum("time_in_source"),
    timeOutAt: timestamp("time_out_at", { withTimezone: true }),
    timeOutSource: sourceEnum("time_out_source"),
    absenceReason: text("absence_reason"),
    /** Placeholder until proof file uploads arrive in step 4. */
    absenceProofNote: text("absence_proof_note"),
    proofVerified: boolean("proof_verified").notNull().default(false),
    overtimeReason: text("overtime_reason"),
    overtimeProofNote: text("overtime_proof_note"),
    overtimeProofVerified: boolean("overtime_proof_verified").notNull().default(false),
    redFlagEvidenceNote: text("red_flag_evidence_note"),
    redFlagEvidenceVerified: boolean("red_flag_evidence_verified").notNull().default(false),
    /** Filled by the leave module in step 3 (FR-2.2a). */
    leavePlanConfirmed: boolean("leave_plan_confirmed").notNull().default(false),
    workflowState: workflowEnum("workflow_state").notNull().default("DRAFT"),
    version: integer("version").notNull().default(1),
    recordedBy: uuid("recorded_by").references(() => users.id),
    recordedByName: text("recorded_by_name"),
    verifiedBy: uuid("verified_by").references(() => users.id),
    verifiedByName: text("verified_by_name"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** NFR-12: both timestamps kept so large gaps can be reported. */
    deviceTimestamp: timestamp("device_timestamp", { withTimezone: true }),
    serverReceivedAt: timestamp("server_received_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("attendance_employee_date_uq").on(t.employeeId, t.date),
    index("attendance_date_idx").on(t.date),
  ],
);

/** NFR-13: every change is a new version; earlier versions stay viewable. */
export const attendanceVersions = pgTable(
  "attendance_record_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recordId: uuid("record_id").notNull().references(() => attendanceRecords.id),
    version: integer("version").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    changedBy: uuid("changed_by").references(() => users.id),
    changedByName: text("changed_by_name").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason"),
  },
  (t) => [uniqueIndex("attendance_versions_uq").on(t.recordId, t.version)],
);

/** NFR-10: append-only (enforced by a trigger in the migrations). */
export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  actorId: uuid("actor_id"),
  actorName: text("actor_name").notNull(),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  reason: text("reason"),
});

/** In-app manager alerts (FR-1.3 "immediately alerts the manager"). */
export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(), // 'RED_FLAG'
    recordId: uuid("record_id").notNull().references(() => attendanceRecords.id),
    message: text("message").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
  },
  (t) => [index("alerts_open_idx").on(t.clearedAt).where(sql`cleared_at is null`)],
);

/**
 * A leave block planned in advance (FR-2.2a). Both the manager and the employee must confirm;
 * each confirmation is stored with who and when. The block covers the employee's ENTIRE available
 * balance as consecutive working days (FR-2.3).
 */
export const leavePlans = pgTable(
  "leave_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id").notNull().references(() => employees.id),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    /** Working days the block consumes (Sundays and holidays never counted). */
    workingDays: integer("working_days").notNull(),
    status: leavePlanStatusEnum("status").notNull().default("PLANNED"),
    createdBy: uuid("created_by").references(() => users.id),
    createdByName: text("created_by_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    managerConfirmedAt: timestamp("manager_confirmed_at", { withTimezone: true }),
    managerConfirmedBy: uuid("manager_confirmed_by").references(() => users.id),
    managerConfirmedByName: text("manager_confirmed_by_name"),
    employeeConfirmedAt: timestamp("employee_confirmed_at", { withTimezone: true }),
    employeeConfirmedBy: uuid("employee_confirmed_by").references(() => users.id),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
  },
  (t) => [index("leave_plans_employee_idx").on(t.employeeId, t.status)],
);

/** One row per leave day, only for confirmed plans. Lets the attendance service validate FR-2.7 quickly. */
export const leavePlanDays = pgTable(
  "leave_plan_days",
  {
    planId: uuid("plan_id").notNull().references(() => leavePlans.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull().references(() => employees.id),
    date: date("date", { mode: "string" }).notNull(),
  },
  (t) => [uniqueIndex("leave_plan_days_employee_date_uq").on(t.employeeId, t.date)],
);

/** Append-only ledger. Balance = SUM(days). Awards (+), taken (-), payouts (-), opening balance adjustments (+/-). */
export const leaveLedger = pgTable(
  "leave_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    employeeId: uuid("employee_id").notNull().references(() => employees.id),
    kind: leaveLedgerKindEnum("kind").notNull(),
    days: integer("days").notNull(),
    /** Payroll month the entry belongs to ('YYYY-MM'). */
    month: text("month"),
    planId: uuid("plan_id").references(() => leavePlans.id),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id),
    createdByName: text("created_by_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("leave_ledger_employee_idx").on(t.employeeId),
    // The monthly award can be credited at most once per employee per month (FR-2.1).
    uniqueIndex("leave_ledger_award_uq").on(t.employeeId, t.month).where(sql`kind = 'AWARD'`),
  ],
);

/**
 * Proof files (NFR-8). The bytes live in private, encrypted storage under `storageKey`; this row holds
 * metadata only. A file counts only after a manager explicitly verifies it. Sick notes are health data (NFR-9):
 * every view is audited and `retainUntil` drives the retention purge.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recordId: uuid("record_id").notNull().references(() => attendanceRecords.id),
    kind: attachmentKindEnum("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    /** Sanitised display name only; never used as a path. */
    originalName: text("original_name").notNull(),
    /** Detected from the file's bytes, not taken from the client. */
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    uploadedByName: text("uploaded_by_name").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    /** Uploaded on or before the end of the following day (SAST). */
    onTime: boolean("on_time").notNull(),
    verified: boolean("verified").notNull().default(false),
    verifiedBy: uuid("verified_by").references(() => users.id),
    verifiedByName: text("verified_by_name"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** Mandatory manager reason when a late file is accepted. */
    lateAcceptReason: text("late_accept_reason"),
    retainUntil: date("retain_until", { mode: "string" }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deleteReason: text("delete_reason"),
    /** Bytes removed by deletion or by the retention purge; the metadata row remains for the audit trail. */
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [index("attachments_record_idx").on(t.recordId)],
);

/**
 * Figures frozen at month lock (FR-4.1/4.2). Later salary or rule changes never alter a locked month.
 * Append-only: re-locking after an authorised reopen writes a new set under the next lock_seq.
 */
export const payrollSnapshots = pgTable(
  "payroll_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    month: text("month").notNull(),
    lockSeq: integer("lock_seq").notNull(),
    employeeId: uuid("employee_id").notNull().references(() => employees.id),
    employeeName: text("employee_name").notNull(),
    staffNumber: text("staff_number").notNull(),
    monthlySalaryCents: integer("monthly_salary_cents").notNull(),
    summary: jsonb("summary").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdByName: text("created_by_name").notNull(),
  },
  (t) => [uniqueIndex("payroll_snapshots_uq").on(t.month, t.lockSeq, t.employeeId)],
);
