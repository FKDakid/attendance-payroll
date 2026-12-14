# Employee Attendance & Payroll Module

A web application for recording daily staff attendance and calculating gross monthly pay, built for an Eswatini business (currency SZL / Lilangeni, SAST time zone). It follows a written Software Requirements Specification (v2.0), implemented in the SRS's own build order.

> **How this was built:** I wrote the requirements and directed the work, tested each stage and gave feedback that changed the design (for example, per-employee salaries and employee registration). The code was written with AI assistance (Claude). I can walk through any part of it.

## What it does

- **Payroll engine:** a standalone TypeScript library with its own tests. Money is stored in whole cents, daily and hourly rates are worked out from each employee's own salary and shift, and lateness, absences and overtime (1.5x and 2x) are calculated by fixed rules.
- **Attendance register:** managers record clock-in and clock-out. The system sets Late and Red Flag (missing clock-off) statuses itself and moves each day through Draft, Submitted and Verified.
- **Proof and overtime:** absence and overtime need a reason and verified proof. Proof files (JPG, PNG, PDF) are encrypted at rest and shown only through short-lived signed links.
- **Leave:** monthly leave accrual, planned leave blocks confirmed by both manager and employee, and a ledger that can never be edited, only added to.
- **Employees and logins:** register employees with their own salary; the app shows the hourly and overtime rates as you type. Role-based access for Manager, Employee, Administrator and Owner.
- **Month close:** Open, Review, Locked, Exported. Locking freezes the figures, credits leave once, and only an Administrator or Owner can reopen it, with a reason. CSV export and printable summary.
- **Owner reports and audit log:** every important action is logged and cannot be altered. Reports cover overtime decisions, edits after submission, reopened months, proof verifications and device-versus-server time gaps.
- **Offline mode:** a manager can keep saving attendance with no signal. Entries are stored encrypted in the browser, upload automatically when the connection returns, and are re-checked by the server.

## Built with

Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, PostgreSQL with Drizzle ORM, Zod, and Vitest. Automated tests run against a real in-process Postgres with the real migrations (62 engine tests and 150 application tests).

## Screenshots

![Picture of Daily Register Page](image.png)
![Picture of the Leave page](image-1.png)
![Picture of the Employee page](image-2.png)
![Picture of the Red Flags page](image-3.png)

## Status and limits

This is a working prototype for learning and demonstration, **not production payroll software**. It has not had a professional security review or a legal check against Eswatini labour rules. Statutory deductions (ENPF, PAYE) are not calculated. All sample data in the seed is fictional. See the sections below for the full list of known gaps.

---

# Employee Attendance & Payroll Module (SRS v2.0)

npm-workspaces monorepo.

| Path                      | What                                                                                                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/payroll-engine` | Step 1. Dependency-free payroll rules library + tests (NFR-17)                                                                                                                                 |
| `apps/web`                | Steps 2 to 4. Next.js app + PostgreSQL: login, daily register, Draft→Submitted→Verified, Late and Red Flag handling, versioning, append-only audit, leave, encrypted proof files, audit viewer |

## Run it locally

```bash
npm install
docker compose up -d                       # PostgreSQL 16 on :5432
cp apps/web/.env.example apps/web/.env.local   # then set SESSION_SECRET and FILE_ENCRYPTION_KEY (openssl rand -hex 32 for each)
npm run db:migrate -w attendance-web      # re-run after every update: it applies only new migrations
npm run db:seed -w attendance-web          # sample staff + employees (dev only)
npm run dev                                # http://localhost:3000
```

Sample logins (password `ChangeMe-Dev-1!`, override with `SEED_PASSWORD`): `manager@example.sz`, `admin@example.sz`, `owner@example.sz`, `thandi@example.sz` (employee).

Tests (no database needed; they use an in-process Postgres with the real migrations):

```bash
npm test
npm run build:engine   # the web app imports the engine from its built output
npm run typecheck
```

Red-flag sweep: the register and red-flag pages sweep on load. For alerts without anyone looking, schedule
`curl -X POST -H "x-cron-secret: $CRON_SECRET" https://<host>/api/cron/red-flags` every 5 minutes.

## Step 2: what is implemented

- **Login + RBAC** (NFR-6/7): scrypt passwords, signed httpOnly cookie, `token_version` bump signs a user out everywhere. Only Managers mark/submit/verify; Employees read their own Submitted/Verified records only (NFR-5).
- **Mark attendance** (FR-1.1/1.2, 4.4/4.5): times stored as UTC instants with a `source` and both device and server timestamps (NFR-12). Day type is decided by the server from the holiday calendar. Late (after 08:30) and Red Flag are set by the system.
- **Workflow** (FR-1.2a): Draft → Submitted → Verified. "Submit day" needs a record for every employee on a working day, and a reason for Late/Half-Day/absences. Editing after submission needs a reason, writes a new version, and returns the record to Submitted.
- **Red flags** (FR-1.3): flagged at shift-window end (17:00, or 16:30/18:00 for 7.5h/9h shifts), alert raised, evidence resolution (confirmed = full day, overtime 0), evidence deadline = end of following day, audited as late if missed.
- **Pay preview**: every register row shows deductions / at-risk E140 / verified vs. not-counted overtime straight from the engine.
- **Integrity** (NFR-10/11/13): every change writes a version snapshot and an audit row; the database itself rejects UPDATE/DELETE/TRUNCATE on `audit_log` and DELETE/UPDATE on versions; locked/exported months reject all changes server-side.

## Step 3: leave (FR-2.x)

- **Balance** is an append-only ledger (awards +, taken −, admin adjustments ±). `reserved` = days held by Planned/Confirmed blocks; `available` = balance − reserved.
- **Award** (FR-2.1): 1 day per full calendar month, credited once per employee per month (database-enforced). A mid-month hire gets none for that month. It is credited for a _finished_ month; step 6 will call it automatically on lock. Until then an Administrator has a button on the Leave page.
- **Opening balances**: Administrator-only adjustment with a mandatory reason (for staff who already have accumulated leave).
- **Planning** (FR-2.2a, 2.3, 2.7): Manager creates a block that must be in the future, cover the **entire available balance** as consecutive working days (Sundays skipped), start and end on working days, contain no public holiday, not overlap other attendance, and touch no locked month. Picking a start date fills in the end date.
- **Dual confirmation**: manager and employee each confirm, in either order, each stored with who and when. Rules are re-checked at confirmation. An unconfirmed plan expires when its start date arrives.
- **Locked once started** (FR-2.6): a block can be cancelled (with a reason) only before day one; its days can only be recorded as Leave, and Leave can only be recorded on a confirmed plan day.
- **Register**: Draft Leave records are created automatically for leave days that have arrived, so the day can be submitted. Leave is paid at the daily rate with no deduction and spans of two payroll months are shown per month (FR-2.5, 2.6).
- **Completion** (FR-2.4): after the last day the days are taken from the balance (balance resets) and accumulation resumes.
- Maintenance (expire, create records, complete) runs when the register / leave pages load and from `POST /api/cron/red-flags`.

## Step 4: proof files and audit (NFR-8, 9, 10)

- **Upload** (Managers only; employees are read-only): JPG, PNG, PDF up to 10 MB, from the camera ("Take photo") or the file picker. The type is detected from the file's bytes, so a renamed `.exe` or HTML file is refused. Names are sanitised and never used as paths.
- **Private encrypted storage**: AES-256-GCM on disk (`STORAGE_DIR`, key in `FILE_ENCRYPTION_KEY`); a tampered file fails to decrypt instead of being served. The storage sits behind a tiny `FileStore` interface (put/get/delete) so S3-compatible storage can replace it without touching anything else.
- **Signed, expiring links**: "View" requests a 5-minute signed link; the download route also needs a signed-in user who is allowed to see that file. Files are served with `nosniff`, no-store and a sandbox CSP.
- **Explicit verification**: a file counts only after a manager verifies it, and only if the reason is recorded. Verifying sets the record's proof flag (so the E140 deduction or overtime pay changes immediately in the preview); un-verifying or deleting the last verified file reverses it.
- **Deadline**: each file records whether it arrived by the end of the following day. A late file can still be accepted, but only with a mandatory reason, which is audited.
- **Health data** (NFR-9): sick notes can be opened only by Managers and the employee concerned (not Administrators or Owners). Every view is written to the audit log. Deleting a file erases its bytes immediately (metadata and hash stay for the audit trail). `PROOF_RETENTION_MONTHS` (default 36) sets when bytes are purged; the purge runs from the cron endpoint.
- **Audit viewer** (`/audit`, Administrators and Owners): filter by action, person, entity, entity ID and date; newest first with paging; before/after values. **Record history** (`/records/<id>`): every version with exactly which fields changed, who and why.
- Employees see only a count and verification status of proof on their own submitted records.

## Decisions to confirm

1. Editing a Verified record sends it back to **Submitted** for re-verification.
2. Evidence can still be recorded after the deadline (it is audited as late) until the month is locked, matching FR-4.3 "unless cleared before the lock".
3. Proof is a text description/reference for now. File upload and encrypted storage are step 4; the verify buttons already exist.
4. A block must equal the **available** balance at the time it is planned. An award credited while a block is planned stays available for the next block rather than changing the block.
   4a. An employee who is not at work on a planned leave day cannot be recorded as Present on it; cancel the plan before day one if plans change.
5. The holiday calendar and settings use engine defaults plus a `holidays` table. The seeded dates are **samples**; an admin screen comes later. Verify the real Eswatini calendar.
6. **Retention period** for sick notes is a placeholder (36 months). Confirm the legal period, and that your hosting region is permitted (SRS section 11) before going live.
   6a. Administrators and Owners can read the audit log and record history (which include absence _reasons_ such as "Flu") but never the proof _files_. Say if reasons should be hidden from them too.
   6b. Back up `STORAGE_DIR` together with the database, and keep `FILE_ENCRYPTION_KEY` safe: without it the files cannot be read.
   6c. No virus scanning of uploads yet (type and size checks only).
7. No login rate-limiting yet. Add it (or put the app behind a gateway) before exposing it publicly.

## Next

5. Offline mode + sync · 6. Month lock/export + reports

## Employees, salaries and logins (added in v4.1)

- **Employees page** (Administrator edits, Owner views): register each employee with their own monthly salary and shift length. The page shows the daily rate (salary / 25), the hourly rate (daily / shift hours, 4 decimals), and overtime per hour at 1.5x and 2x. Changing salary or shift needs a reason and is audited. Changes apply to months that are not locked.
- **Logins page** (Administrator): create logins, reset passwords, deactivate. Resetting or deactivating signs the person out everywhere.
- Managers register employees and enter their salaries; the register shows each person's hourly rate.

### Setting the file encryption key (Windows PowerShell)

    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

Paste the 64-character result as `FILE_ENCRYPTION_KEY=` in `apps/web/.env.local`, then restart `npm run dev`.

## Step 6: payroll months, reports and export

- **Payroll months** (Managers, Administrators, Owners): each month goes Open -> Review -> Locked -> Exported.
  - A month can be locked only after its last day, and only when every attendance record is Verified.
  - Locking freezes each employee's figures in `payroll_snapshots` (append-only), credits that month's leave awards once, and turns unresolved Red Flags and unexcused absences into deductions.
  - Changing a salary later does not change a locked month.
  - Only an Administrator or Owner can reopen, with a reason. Re-locking writes a new frozen set (`lock_seq`) and never credits leave twice.
- **Pay figures** are visible to Administrators and Owners only. Managers see counts and hours.
- **Export:** Administrators and Owners download a CSV (UTF-8, opens in Excel). The first download marks the month Exported, and every download is audited. The "Statutory deductions" column is empty on purpose so ENPF/PAYE can be added later (FR-4.4).
- **PDF:** use "Print / save as PDF" on the month page (browser print).
- **Owner reports** (`/reports`): overtime decided, edits after submission, reopened months, proof verifications, and device-versus-server time gaps (`DEVICE_GAP_MINUTES`, default 10). Absence reasons and proof files are not shown there.
- A month with working days that have no verified record shows a warning. Such days are neither deducted nor paid extra.

## Step 5: offline mode and sync (Managers)

- Saving an attendance entry while offline (or when the server cannot be reached) stores it on the device and uploads it automatically when the connection returns. Retries happen when the browser comes online and every 30 seconds.
- The header shows "All synced", "N entries waiting to upload", "Offline" or "N need attention". Click it to see the entries.
- Uploading never approves anything: the entry is a normal Draft and still has to be submitted and verified online.
- The server re-checks everything. An entry for a month locked in the meantime, an invalid time, or a record someone else changed (version conflict) is refused and stays in the list as "needs attention" until you discard it and re-enter it.
- Replaying the same entry is harmless (no duplicate versions).
- Entries are encrypted (AES-GCM) before being stored in the browser database. The key lives in the same browser profile, so this protects against casual reading, not against someone with full access to the signed-in device. Use device lock screens.
- The service worker caches the register page and app files so the register opens without signal after you have opened it once online. Other dates you have not visited are not available offline.
- Verifying, submitting a day, proof upload and leave actions need a connection by design.
- Not covered by automated tests: the real IndexedDB and service worker in a browser. Please try the offline flow once by hand (browser developer tools -> Network -> Offline).

## Known gaps / decisions for you

- Statutory deductions (ENPF, PAYE) are not calculated. Totals are gross.
- XLSX and server-made PDF are not included; CSV and browser print are.
- Retention period (36 months), public holiday list and sector wage rules are placeholders to confirm.
- No login rate limiting, forced first-login password change, or virus scanning of uploads yet.
- NFR-14 (hash chain) and NFR-15 (automated backups) are not implemented. Back up the database and `STORAGE_DIR` yourself.
