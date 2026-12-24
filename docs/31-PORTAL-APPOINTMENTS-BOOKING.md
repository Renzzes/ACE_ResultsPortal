# Patient-portal Appointments page, FAQs page, and online booking

**Date:** 2026-12-24
**Status:** Implemented in source; no database change is required for this work
**Superseded in part by:** `docs/32-PORTAL-APPOINTMENT-CANCEL-AND-REALTIME.md` (patient cancel of a
confirmed visit with a reason, the scheduler-side change, self-refreshing lists and appointment bell
entries)
**Scope:** `lib/db/src/repos/scheduler-appointments.ts`,
`artifacts/api-server/src/lib/scheduler-api.ts`, `artifacts/api-server/src/routes/portal.ts`,
`lib/api-spec/openapi.yaml`,
`artifacts/ace-results-portal/src/pages/{portal/appointments,portal/faqs,portal/dashboard}.tsx`,
`artifacts/ace-results-portal/src/{App.tsx,components/layout/patient-layout.tsx,lib/admin-api.ts}`,
`scripts/src/test-portal-appointments-page.ts`

---

## Goal

Four asks, all on the patient portal:

1. **Date of Birth is back** in the patient card next to the name (it was removed by mistake).
2. **The Need Help card is gone** from the dashboard — Help & Support is already in the navbar.
3. **FAQs got their own page** with a navbar entry.
4. **Appointments got their own page** built to the approved mock-up, and **Book an Appointment works** —
   the request lands in ShanScheduler as `pending` and only shows as confirmed after the secretary
   approves it.

---

## Step 1 — nothing to run in SSMS

No new table, column, or grant. The Appointments page reads the same `ShanScheduler.dbo.Appointments`
rows the dashboard already reads, and booking goes out over HTTP, so the Portal still never writes SQL
to ShanScheduler. Migrations **036** and **037** from `docs/30-PORTAL-PROMOTIONS-FAQS.md` are still the
only ones pending.

---

## Step 2 — the ShanScheduler API is the only booking path

`C:\Users\FILESERVER\Desktop\scheduler\scheduler` was reviewed read-only. Its booking pipeline is:

| Endpoint | Auth | What it does |
| --- | --- | --- |
| `GET /api/his/patients/search?q=` | public | name-prefix search against `LiveDB_ACE` (read-only), returns candidate tokens |
| `POST /api/his/patients/select` | public | turns a candidate into a 5-minute HMAC `verificationToken` |
| `POST /api/appointments` | public | transaction + reference generator + availability rules + `dbo.Logs` row, stores `Status='pending'` |
| `POST /api/appointments/cancel` | public | sets `Status='cancelled'` (pending, and — since doc 32 — confirmed with a reason) |
| `PUT /api/appointments/:id/status` | admin/secretary cookie | the secretary's confirm, which may also assign `AppointmentTime` |
| `GET /api/doctors/:id/bookable-dates?days=` | public | the clinic calendar (events, schedule overrides, weekly templates, occupancy) |

The Portal calls these over loopback instead of writing SQL, because that is what keeps the
secretary-approval flow, the confirmation email, the audit log and the `APT-YYYYMMDD-XXXX` reference
format intact. At the time this was written, **nothing in the scheduler repo or its database was
altered**; doc 32 later changed its cancel endpoint by request.

`artifacts/api-server/src/lib/scheduler-api.ts` is the client. Its base URL is
`SCHEDULER_API_BASE_URL`, defaulting to `http://127.0.0.1:3002`; `SCHEDULER_API_TIMEOUT_MS` defaults
to 8000.

### Why the HIS token dance

ShanScheduler joins a portal patient to an appointment on `Appointments.PatientHisId` only, and its API
deliberately refuses a raw `patientHisId` from the caller — it accepts only the id behind a token *it*
signed. So the Portal searches the patient's own name, keeps the candidate whose HIS id equals the
portal account's `patient_his_id`, exchanges it for the token, and books with that. If no candidate
matches, booking is refused rather than creating a row the patient can never see.

### What the patient sees after booking

The scheduler writes `pending` with `AppointmentTime = NULL` — the clinic assigns the time when it
confirms. So a new booking appears in **Upcoming** as an amber *Awaiting confirmation* pill with
"Time to be confirmed by the clinic". When the secretary confirms in the scheduler, the existing read
path picks up `confirmed` plus the time, and the scheduler emails the patient.

---

## Step 3 — the pages

**`/portal/appointments`** — hero ("Your Appointments" + subtitle + green **Book Appointment**), the
three tabs `Upcoming Appointments (n)` / `Past Appointments` / `Cancelled Appointments`, and the right
column **Quick Actions** + **Appointment Notes**, matching the mock-up. Each card has the date block
(`NOV` / `15` / `Fri`), status pill, service title, `Dr. …`, specialty, time, location
(`ACE Medical Center – Cebu` / department or *Outpatient Department (OPD)*), **View Details** and
**Cancel Appointment**.

- Data comes from one new read-only repo function, `findPatientAppointmentLists()`: a single bounded
  13-month SELECT, bucketed in TypeScript into upcoming (pending/confirmed and dated today or later),
  past, and cancelled. Cancelled statuses are kept on purpose — the dashboard carousel excludes them.
- **Book** opens a dialog: doctor search (ShanScheduler's own doctor rows, ≥3 letters) → the clinic
  calendar of bookable dates → reason for visit. Names, contact, email and HIS id come from the portal
  session, never the request body.
- **Reschedule** is honest: ShanScheduler has no reschedule operation, so the dialog explains that the
  patient books the new date and cancels the request they no longer need.
- **Cancel** was limited to the patient's own `pending` requests. The scheduler's cancel endpoint is
  open by reference alone, so the Portal first proves the reference is on this patient's record.
  Doc 32 widened this to confirmed visits and made a reason mandatory.
- Booking is capped at 8 attempts per hour per session (`appointmentWriteLimiter`).

**`/portal/faqs`** — its own page in the house style (full-bleed green band, `PatientDashboard_BG.png`),
search box, every active question as a row, the answer in a dialog. Navbar entry **FAQs** sits under
About Our Hospital. The dashboard keeps its five-question preview; **View All** now navigates here
instead of opening a dialog, so `FaqAllDialog` was deleted.

**Dashboard card** — DOB returns as `45 years old · DOB: March 4, 1981`. The appointments column now
features *today's* booking when there is one (pill says `Today`, otherwise `Upcoming`), shows
`+N more today`, and **View all** goes to `/portal/appointments`.

---

## Decisions

- **HTTP to the scheduler, not INSERT.** A direct insert would need a write grant on ShanScheduler,
  would duplicate the reference generator and availability checks, and would skip `dbo.Logs` and the
  confirmation email. The user's rule was no change to the scheduler repo or its database; calling its
  public API is the only path that respects that.
- **`bookingEnabled` is computed, not assumed.** An account with no `patient_his_id`, or a deployment
  with `SCHEDULER_API_BASE_URL` pointed at an empty string, shows the reason instead of a dead button.
- **No new `audit_logs` action.** `CK_audit_logs_action` is a closed list, so booking and cancelling
  reuse `edit` with a `portal_appointment_*` detail prefix. ShanScheduler's own `dbo.Logs` stays the
  authoritative record. Adding dedicated actions would need migration 038 — not worth a DB change here.
- **The scheduler's cancel rule is surfaced, not worked around.** Patients cancel requests; the clinic
  changes confirmed visits. (Relaxed in doc 32, where a patient may cancel a confirmed visit provided
  they state a reason that the secretary then sees.)

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-contract                     # 7/7
pnpm.cmd --dir scripts run test-portal-appointments-page     # 9/9
pnpm.cmd --dir scripts run test-portal-promotions-faqs       # 12/12
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password
pnpm.cmd --dir artifacts/ace-results-portal run build
```

`test-portal-appointments-page` asserts the negative cases too: the scheduler client contains no
INSERT/UPDATE/DELETE/EXEC and never imports the database pool, no booking field is read from
`req.body` for patient identity, and a cancel that is not the patient's own pending row is refused.

---

## Deploy

Commit, then **Resolve → Build (isolated) → Deploy to production** in the Manager.

**Before booking can be used, the scheduler has to be running.** As of 2026-12-24 `:3003` (portal) is
listening and `:3002` (scheduler) is not, and there is no scheduled task for it. Start it with
`C:\Users\FILESERVER\Desktop\scheduler\scheduler\start.bat`. With the scheduler down, the Appointments
page still renders from the database read, and Book returns *The scheduling service could not be
reached* (503) rather than a false success.

Note: `start.bat` uses 3002 and falls back to **3003** only if 3002 is busy — which would collide with
the portal API. Keep 3002 free for the scheduler.
