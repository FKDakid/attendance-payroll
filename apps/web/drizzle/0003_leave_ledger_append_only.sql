-- The leave ledger is append-only like the audit log: corrections are new entries, never edits.
CREATE TRIGGER leave_ledger_append_only BEFORE UPDATE OR DELETE ON leave_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
ALTER TABLE leave_plans ADD CONSTRAINT leave_plans_dates_chk CHECK (end_date >= start_date AND working_days > 0);
