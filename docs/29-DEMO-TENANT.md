# Local demo tenant — `seed-demo` / `clear-demo`

**Date:** 2026-12-24
**Status:** Implemented in source; **never run against a database by this repo**
**Scope:** `scripts/src/seed-demo.ts`, `scripts/src/clear-demo.ts`, `scripts/src/test-demo-tenant.ts`

---

## Goal

A portal that looks like the live one — long lists, pagination, lit badges, populated charts — built
from synthetic records, in a **separate database**, so a walkthrough or a screenshot session shows real
UI behaviour without touching production data.

Volume is a parameter, not a different method. `--scale=realistic` writes ~120 patients and ~700
result documents spread over six months. `--scale=heavy` writes 400 patients over twelve.

Everything lands in the **portal demo database only**. `LiveDB_ACE` and `ShanScheduler` stay read-only
and are not even connected to: neither script imports `getHisPool`, `hisRequest` or the scheduler pool,
which is what `test-demo-tenant` asserts rather than trusting a comment.

---

## Step 1 — create the demo database (SSMS, you run this)

The migrations cannot be replayed into a new database: every file in `docs/migration/sql/` starts with
`USE [ACE_ResultsPortal];`, and 034/035 additionally `THROW` when `DB_NAME() <> N'ACE_ResultsPortal'`.
So copy the **schema**, do not re-run migrations.

In SSMS, right-click the live `ACE_ResultsPortal` database:

1. **Tasks → Generate Scripts**
2. Choose specific objects → tick every table under `dbo` (or just the ones listed in the Writes table)
3. **Advanced → Types to script: Schema only** — no data
4. Save to **New Query Window**
5. In that window, replace the first line `USE [ACE_ResultsPortal];` with `USE [ACE_ResultsPortal_Demo];`
   and run it.

Or, from a query window, if the demo database does not exist yet:

```sql
CREATE DATABASE ACE_ResultsPortal_Demo;
```

`seed-demo` inserts the reference rows a scripted database is missing (`departments` and the RBAC
permission grid), so migration 006 does not need to be replayed.

## Step 2 — seed it

```bash
cd /e/ACERPTS/ACE-Results-Portal-Manager/work/ae-candidate
pnpm --dir scripts run seed-demo -- --db=ACE_ResultsPortal_Demo --scale=realistic
```

That prints the plan and writes nothing. Read the `target` line, then:

```bash
pnpm --dir scripts run seed-demo -- --db=ACE_ResultsPortal_Demo --scale=realistic --yes
```

The script forces `DB_DATABASE` to the `--db` value over whatever `.env` says, then re-checks
`DB_NAME()` on the open connection and aborts before any write if it resolves to `ACE_ResultsPortal`.
It also refuses `NODE_ENV=production`, refuses a name containing anything but letters/digits/underscore,
and refuses to run twice — because notifications, messages, prescriptions and audit rows are appended
rather than merged, a second pass would double them. Clear and re-seed instead, or pass `--force`.

Timing: ~700 PDFs and ~2,500 rows finish in a couple of minutes on a local instance.

## Step 3 — look at it

Point `DB_DATABASE` in `E:\ACERPTS\app\.env` (or the checkout's `.env` when running from source) at
`ACE_ResultsPortal_Demo`, restart the API on :3003, and open the portal. Run the API and the seed from
the same tree, otherwise the API cannot see the PDFs — the seed prints the storage root it wrote to.

```bash
pnpm --dir scripts run clear-demo -- --db=ACE_ResultsPortal_Demo --yes   # removes everything it created
```

---

## Credentials

| Role | Username | Password | Where |
| --- | --- | --- | --- |
| Patient (primary) | `demo.patient` | `Demo@2026` | `/login` — also type last name **Demo** |
| Patient (volume) | `demo.pt002` … | `Demo@2026` | `/login` — last name is in the Patients list |
| Staff (Medical Records) | `demo.staff` | `Demo@2026` | `/login` |
| Staff (Lab / Radiology / Endoscopy) | `demo.lab`, `demo.rad`, `demo.endo` | `Demo@2026` | `/login` |
| Doctors | `demo.doctor`, `demo.doc2` … `demo.doc6` | `Demo@2026` | `/login` |
| Admin | `demo.admin` | `Demo@2026` | `/login` |

Every released demo document unlocks with the access code **`ACE-DEMO-2026`**.

The primary patient is *Maria Elena Demo*, `patient_his_id = DEMO-PT-0001`, DOB 1985-03-12.

---

## Volume per scale

| | light | realistic | heavy |
| --- | --- | --- | --- |
| Patients | 30 | 120 | 400 |
| Months of history | 3 | 6 | 12 |
| Documents (≈) | 100 | 700 | 2,800 |
| Message threads | 8 | 26 | 70 |
| Audit rows | 80 | 320 | 900 |
| Support requests | 6 | 24 | 60 |

## What each screen shows

**Patient** — eight curated documents in Your Diagnostic Results across laboratory, radiology,
ultrasound, MRI, ECG and rehabilitation. Seven are released and unlockable, one is `pending`, and one
of the released came through `after_physician_review` with a review marked patient-visible. Plus
notifications (one unread thread keeps the badge lit), prescriptions with items, physician notes, and
twelve Our Doctors cards that each have a Read Description to open.

**Staff** — the same rows in the results desk with the unreleased ones still awaiting release, the
patients in the directory through `patient_departments`, the support-request queue in both pending and
completed states, and the message threads.

**Doctor** — results assigned through `result_physicians`, their patients, and reviews in both
patient-visible and hidden states.

**Admin** — populated counts, the activity trend from `audit_logs`, six published announcements plus
one draft, and the Our Doctors grid.

---

## What stays thin, on purpose

Anything backed by **LiveDB_ACE** or **ShanScheduler**: identity verification at registration, the HIS
doctor lookup, physician payments, and the appointment lists. The demo accounts carry no
`his_datacenter_id` and no `scheduler_doctor_id`, and those screens query the read-only systems by
design. Faking them would mean writing to HIS or branching the API around it — both rejected.

---

## Decisions

**A separate database, not rows in the live one.** Volume means hundreds of patients; that many demo
rows in `ACE_ResultsPortal` would distort every admin count, every audit filter and every export, and
would be visible to real staff. `--db` plus the post-connect `DB_NAME()` check makes the live database
unreachable by accident.

**Schema copied, migrations not replayed.** The migration files are written against one hard-coded
database name and two of them refuse any other. Generate Scripts (schema only) is the honest way to get
an identical shape.

**Reference data is seeded, not assumed.** `departments` and the `role_permissions` grid are inserted if
absent via `seedPermissionsForDepartment`, because a schema-only copy of a fresh environment may not
have them and the staff gates read that table.

**Optional columns are probed, not assumed.** `hospital_doctors.description` (035) and
`result_reviews.patient_visible` (018) are checked with `COL_LENGTH` before use, and the whole block is
skipped with a printed reason when the table is absent — so an older demo database seeds rather than
fails at row 600.

**Deterministic generation.** A seeded mulberry32 replaces `Math.random`, so the same `--scale` always
produces the same people and documents. Screenshots stay comparable, and a re-run after a clear is
byte-identical.

**One password for all accounts.** Many secrets is many chances to type the wrong one into a demo, and
`Demo@2026` still clears the eight-character staff policy.

**Fixed access code, bcrypt-hashed like a real one.** `verifyResultAccessCode` compares with
`bcrypt.compare`, so the seed hashes `ACE-DEMO-2026` at cost 12 **once** and reuses the digest across
every released row — hashing per document would take minutes for no benefit. `access_code_encrypted` is
left NULL: the portal unlock path never needs it, and the seal key belongs to the API process, not to a
script.

**`file_name` starts as `placeholder.pdf`.** The storage validator rejects an extension-less key, so a
row must never be readable before its file exists. The id is only known after the insert, so the row is
inserted with a valid placeholder and updated to `results/<id>/result.pdf` plus its byte size once the
PDF is on disk.

**Cleanup is scoped by name pattern, not by id range.** `username LIKE 'demo.%'` and
`patient_his_id LIKE 'DEMO-PT-%'` cannot sweep real rows, and children go before `dbo.users` because
most foreign keys are `NO ACTION`. Our Doctors cards are removed by their exact seeded names, so a
doctor added by hand in the demo database survives.

---

## Verification

- `pnpm --filter @workspace/scripts exec tsc -p tsconfig.json --noEmit` and `-p tsconfig.tests.json` — clean.
- `test-demo-tenant` — 12/12, including the HIS/scheduler import ban, the constraint sweep of every
  planned category and status, the parameter-limit guard, and a live `buildPdf` render.
- Dry runs of both scripts print the plan and exit non-zero without opening a connection.
- Generation was exercised for real for 30 patients / 103 documents: unique HIS ids, unique file names,
  valid `%PDF` headers, ~1.8 KB per document.
- **Not run:** the seed against a database. It writes rows, so it is yours to execute once the printed
  target is the demo database you created.
