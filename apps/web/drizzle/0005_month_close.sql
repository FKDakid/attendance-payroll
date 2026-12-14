CREATE TABLE "payroll_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"lock_seq" integer NOT NULL,
	"employee_id" uuid NOT NULL,
	"employee_name" text NOT NULL,
	"staff_number" text NOT NULL,
	"monthly_salary_cents" integer NOT NULL,
	"summary" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payroll_months" ADD COLUMN "lock_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_snapshots" ADD CONSTRAINT "payroll_snapshots_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_snapshots_uq" ON "payroll_snapshots" USING btree ("month","lock_seq","employee_id");--> statement-breakpoint
CREATE TRIGGER payroll_snapshots_append_only BEFORE UPDATE OR DELETE ON payroll_snapshots
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
