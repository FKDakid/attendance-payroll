-- NFR-10: the audit log is append-only. UPDATE/DELETE/TRUNCATE are rejected by the database itself,
-- so even the application's own account cannot rewrite history. Record versions (NFR-13) are protected the same way.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: append-only table', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER attendance_versions_append_only BEFORE UPDATE OR DELETE ON attendance_record_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
ALTER TABLE employees ADD CONSTRAINT employees_shift_minutes_chk CHECK (shift_minutes IN (450, 480, 540));
--> statement-breakpoint
ALTER TABLE employees ADD CONSTRAINT employees_salary_chk CHECK (monthly_salary_cents IS NULL OR monthly_salary_cents > 0);
--> statement-breakpoint
ALTER TABLE attendance_records ADD CONSTRAINT attendance_times_chk
  CHECK (time_out_at IS NULL OR time_in_at IS NULL OR time_out_at > time_in_at);
