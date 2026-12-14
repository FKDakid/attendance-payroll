CREATE TYPE "public"."day_type" AS ENUM('WORKING_DAY', 'REST_DAY', 'PUBLIC_HOLIDAY');--> statement-breakpoint
CREATE TYPE "public"."month_state" AS ENUM('OPEN', 'REVIEW', 'LOCKED', 'EXPORTED');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('MANAGER', 'EMPLOYEE', 'ADMINISTRATOR', 'OWNER');--> statement-breakpoint
CREATE TYPE "public"."clock_source" AS ENUM('MANAGER', 'SELF', 'DEVICE');--> statement-breakpoint
CREATE TYPE "public"."attendance_status" AS ENUM('PRESENT', 'LATE', 'HALF_DAY', 'RED_FLAG', 'LEAVE', 'EXCUSED_ABSENCE', 'UNEXCUSED_ABSENCE');--> statement-breakpoint
CREATE TYPE "public"."workflow_state" AS ENUM('DRAFT', 'SUBMITTED', 'VERIFIED');--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"record_id" uuid NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "attendance_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"date" date NOT NULL,
	"day_type" "day_type" NOT NULL,
	"status" "attendance_status" NOT NULL,
	"time_in_at" timestamp with time zone,
	"time_in_source" "clock_source",
	"time_out_at" timestamp with time zone,
	"time_out_source" "clock_source",
	"absence_reason" text,
	"absence_proof_note" text,
	"proof_verified" boolean DEFAULT false NOT NULL,
	"overtime_reason" text,
	"overtime_proof_note" text,
	"overtime_proof_verified" boolean DEFAULT false NOT NULL,
	"red_flag_evidence_note" text,
	"red_flag_evidence_verified" boolean DEFAULT false NOT NULL,
	"leave_plan_confirmed" boolean DEFAULT false NOT NULL,
	"workflow_state" "workflow_state" DEFAULT 'DRAFT' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"recorded_by" uuid,
	"recorded_by_name" text,
	"verified_by" uuid,
	"verified_by_name" text,
	"verified_at" timestamp with time zone,
	"device_timestamp" timestamp with time zone,
	"server_received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance_record_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"record_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"changed_by" uuid,
	"changed_by_name" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" uuid,
	"actor_name" text NOT NULL,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_number" text NOT NULL,
	"first_name" text NOT NULL,
	"middle_name" text,
	"surname" text NOT NULL,
	"department" text NOT NULL,
	"job_title" text NOT NULL,
	"monthly_salary_cents" integer,
	"shift_minutes" integer DEFAULT 480 NOT NULL,
	"employment_start" date NOT NULL,
	"employment_end" date,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"date" date PRIMARY KEY NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_months" (
	"month" text PRIMARY KEY NOT NULL,
	"state" "month_state" DEFAULT 'OPEN' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"full_name" text NOT NULL,
	"staff_number" text,
	"role" "role" NOT NULL,
	"employee_id" uuid,
	"password_hash" text NOT NULL,
	"token_version" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_record_id_attendance_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."attendance_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_record_versions" ADD CONSTRAINT "attendance_record_versions_record_id_attendance_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."attendance_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_record_versions" ADD CONSTRAINT "attendance_record_versions_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alerts_open_idx" ON "alerts" USING btree ("cleared_at") WHERE cleared_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_employee_date_uq" ON "attendance_records" USING btree ("employee_id","date");--> statement-breakpoint
CREATE INDEX "attendance_date_idx" ON "attendance_records" USING btree ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_versions_uq" ON "attendance_record_versions" USING btree ("record_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_staff_number_uq" ON "employees" USING btree ("staff_number");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_uq" ON "users" USING btree ("email");