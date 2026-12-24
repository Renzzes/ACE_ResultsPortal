# Local demo tenant — `seed-demo` / `clear-demo`

**Date:** 2026-12-24
**Status:** Implemented in source; **never run against a database by this repo**
**Scope:** `scripts/src/seed-demo.ts`, `scripts/src/clear-demo.ts`, `scripts/src/test-demo-tenant.ts`

---

## Goal

Four throwaway accounts — patient, staff, doctor, admin — that open the portal on real screens with
populated content, so a walkthrough or a screenshot session does not need production records.

Everything is written into the **portal database only**. `LiveDB_ACE` stays read-only and is not even
connected to: neither script imports `getHisPool`, `hisRequest` or the scheduler pool, which is what
`test-demo-tenant` asserts rather than trusting a comment.

---

## Run it

```bash
cd /e/ACERPTS/ACE-Results-Portal-Manager/work/ae-candidate
pnpm --dir scripts run seed-demo              # prints the plan and the target server/database, writes nothing
pnpm --dir scripts run seed-demo -- --yes     # writes
```

Read the `Target database:` line before adding `--yes`. The script connects with the same `.env` the
API uses, so if that file points at the hospital server it will write there.

```bash
pnpm --dir scripts run clear-demo -- --yes    # removes everything it created
```

Both refuse to run when `NODE_ENV=production`, and both need the literal `--yes`.

## Credentials

| Role | Username | Password | Where |
| --- | --- | --- | --- |
| Patient | `demo.patient` | `Demo@2026` | `/login` — also type last name **Demo** |
| Staff (Medical Records) | `demo.staff` | `Demo@2026` | `/login` |
| Doctor (physician) | `demo.doctor` | `Demo@2026` | `/login` |
| Admin (super_admin) | `demo.admin` | `Demo@2026` | `/login` |

Every released demo document unlocks with the access code **`ACE-DEMO-2026`**.

The patient's portal row is `patient_his_id = DEMO-PT-001`, name *Maria Elena Demo*, DOB 1985-03-12.

---

## What each screen shows

**Patient** — eight documents in Your Diagnostic Results across laboratory, radiology, ultrasound,
MRI, ECG and rehabilitation. Seven are released and unlockable, one is `pending` (staff-side only), and
one of the released seven came through `after_physician_review` with a review marked patient-visible.
Three notifications (one unread thread keeps the message badge lit), two prescriptions with their
items, two physician notes, and three entries in Admin → Our Doctors so the patient cards have a Read
Description to open.

**Staff** — the same eight rows in the results desk with the pending one still awaiting release, the
patient in the directory through `patient_departments` (medical_records, laboratory, radiology), and
the message thread with the patient.

**Doctor** — seven results assigned through `result_physicians`, one patient, one visible review and
one hidden review so both states are on screen.

**Admin** — the seeded counts, the announcement, and the Our Doctors card grid.

---

## What stays empty, on purpose

Anything backed by **LiveDB_ACE** or **ShanScheduler**: identity verification at registration, the HIS
doctor lookup, physician payments, and the appointment lists. The demo accounts carry no
`his_datacenter_id` and no `scheduler_doctor_id`, and those screens query the read-only systems by
design. Faking them would mean either writing to HIS or branching the API around it — both rejected.

Result files are written under the storage root the script prints (`artifacts/api-server/uploads`
unless `RESULT_STORAGE_ROOT` overrides it). If the API runs from a different checkout, it will not see
those PDFs; run both from the same tree.

---

## Decisions

**One password for all four accounts.** Four secrets is four chances to type the wrong one into a
demo, and `Demo@2026` still clears the eight-character staff policy. Patient passwords are accepted as
typed, so nothing else gates them.

**Fixed access code, bcrypt-hashed like a real one.** `verifyResultAccessCode` compares with
`bcrypt.compare`, so the seed hashes `ACE-DEMO-2026` at cost 12 instead of storing anything readable.
`access_code_encrypted` is left NULL: the portal unlock path never needs it, and the seal key belongs
to the API process, not to a script. Staff who print or re-email a demo code will simply issue a new
one, which is the honest behaviour.

**`file_name` starts as `placeholder.pdf`.** The storage validator rejects an extension-less key, so a
row must never be readable as `pending`. The id is only known after the insert, so the row is inserted
with a valid placeholder and updated to `results/<id>/result.pdf` in the same call.

**Cleanup is scoped by username and by `DEMO-PT-001`, not by id ranges.** It cannot sweep real rows by
accident, and it deletes children before `dbo.users` because most foreign keys are `NO ACTION`.

**Re-seeding is blocked, not merged.** If the demo patient already has `DEMO-%` documents the script
stops and points at `clear-demo`. Half-refreshed fixtures are worse than a deliberate reset.

---

## Verification

- `pnpm --filter @workspace/scripts run typecheck` clean.
- `test-demo-tenant` — 7/7.
- `pnpm --dir scripts run seed-demo` (no `--yes`) prints the plan and exits without connecting.
- The pdf-lib calls were executed standalone and produce a valid single-page PDF.
- **Not run:** the seed itself. It writes rows, so it is yours to execute once the printed target
  database is the one you want.
