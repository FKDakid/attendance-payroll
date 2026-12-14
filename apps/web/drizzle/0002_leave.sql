CREATE TYPE "public"."leave_ledger_kind" AS ENUM('AWARD', 'TAKEN', 'PAYOUT', 'ADJUSTMENT');--> statement-breakpoint
CREATE TYPE "public"."leave_plan_status" AS ENUM('PLANNED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'EXPIRED');--> statement-breakpoint
CREATE TABLE "leave_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" "leave_ledger_kind" NOT NULL,
	"days" integer NOT NULL,
	"month" text,
	"plan_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leave_plan_days" (
	"plan_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"date" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leave_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"working_days" integer NOT NULL,
	"status" "leave_plan_status" DEFAULT 'PLANNED' NOT NULL,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"manager_confirmed_at" timestamp with time zone,
	"manager_confirmed_by" uuid,
	"manager_confirmed_by_name" text,
	"employee_confirmed_at" timestamp with time zone,
	"employee_confirmed_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text
);
--> statement-breakpoint
ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_plan_id_leave_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."leave_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_plan_days" ADD CONSTRAINT "leave_plan_days_plan_id_leave_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."leave_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_plan_days" ADD CONSTRAINT "leave_plan_days_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_plans" ADD CONSTRAINT "leave_plans_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_plans" ADD CONSTRAINT "leave_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_plans" ADD CONSTRAINT "leave_plans_manager_confirmed_by_users_id_fk" FOREIGN KEY ("manager_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_plans" ADD CONSTRAINT "leave_plans_employee_confirmed_by_users_id_fk" FOREIGN KEY ("employee_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_ledger_employee_idx" ON "leave_ledger" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_ledger_award_uq" ON "leave_ledger" USING btree ("employee_id","month") WHERE kind = 'AWARD';--> statement-breakpoint
CREATE UNIQUE INDEX "leave_plan_days_employee_date_uq" ON "leave_plan_days" USING btree ("employee_id","date");--> statement-breakpoint
CREATE INDEX "leave_plans_employee_idx" ON "leave_plans" USING btree ("employee_id","status");