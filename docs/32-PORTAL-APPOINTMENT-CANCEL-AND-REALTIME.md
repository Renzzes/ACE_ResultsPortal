# Banner standard, patient-cancelled appointments, and self-refreshing lists

**Date:** 2026-12-24
**Status:** Implemented in source; migration **038** must be run in SSMS before appointment bell entries appear
**Depends on:** `docs/30-PORTAL-PROMOTIONS-FAQS.md` (036, 037), `docs/31-PORTAL-APPOINTMENTS-BOOKING.md`
**Scope:** `docs/migration/sql/038_add_notification_entity_key.sql`, `lib/db/src/repos/notifications.ts`,
`lib/db/src/repos/scheduler-appointments.ts`, `artifacts/api-server/src/lib/{portal-appointments,scheduler-api,notify-promotion-published}.ts`,
`artifacts/api-server/src/routes/{portal,admin}.ts`, `lib/api-spec/openapi.yaml`,
`artifacts/ace-results-portal/src/{lib/doctor-photo.ts,lib/admin-api.ts,lib/notification-utils.ts}`,
`artifacts/ace-results-portal/src/pages/portal/{dashboard,appointments}.tsx`,
`artifacts/ace-results-portal/src/pages/admin/promotions.tsx`,
`C:\Users\FILESERVER\Desktop\scheduler\scheduler\{server/server.js,server/mailer.js,server/appointmentEmails.test.js,client/src/pages/SecretaryPage.jsx}`,
`scripts/src/test-{portal-appointments-page,portal-promotions-faqs,patient-notifications}.ts`

---

## Goal

Six things the user reported after testing the appointments build:

1. The **Promotions and Updates** banner looked squashed, and Admin accepted any picture at all.
2. **FAQs** and **Our Doctors** did not line up, and a long FAQ list pushed the page taller.
3. **Booking errored on the patient's screen but succeeded in ShanScheduler** and appeared on the
   Appointments page.
4. A confirmed visit still said *"Time to be confirmed by the clinic"*, and nothing moved without a reload.
5. **Notifications** had to work for appointments, results, and Promotions and Updates.
6. A **Cancel** button on every appointment card, with a required reason that the secretary also sees,
   live on both sides.

---

## Step 1 — run migration 038 in SSMS

`docs/migration/sql/038_add_notification_entity_key.sql` adds `dbo.notifications.entity_key
NVARCHAR(128) NULL` plus its index to **ACE_ResultsPortal**.

Appointment references (`APT-…`) are ShanScheduler's VARCHAR keys, so they cannot live in the existing
`entity_id INT` column. Without a string key there is no way to say "this patient has already been told
about this appointment being confirmed", and every 10-second poll would add another bell entry.

Nothing else needs running. 036 and 037 are already applied (verified read-only: 1 promotion, 7 FAQs).

If 038 is skipped the portal still works: appointment notification writes are caught and logged, and the
appointment list renders normally.

---

## Step 2 — one standard banner, enforced on upload

`artifacts/ace-results-portal/src/lib/doctor-photo.ts` no longer stretches an arbitrary picture to
1400 px. `fileToBannerDataUrl()` now:

- declares the standard: `BANNER_WIDTH = 1600`, `BANNER_HEIGHT = 900`, `BANNER_SPEC = "1600 × 900 px (16:9)"`;
- refuses non-images, files over 5 MB, sources smaller than 1200 × 675 (the message quotes the pixel
  size actually found), and anything whose aspect ratio is outside 1.3–2.6 — a portrait poster would
  lose most of its artwork to the crop, so it is rejected rather than mangled;
- centre-crops to 16:9 and rescales to exactly 1600 × 900, then encodes JPEG at 0.9.

Admin (`pages/admin/promotions.tsx`) states the standard in the add and edit forms and previews at 16:9.
The patient dashboard renders the carousel, its skeleton and its empty state at `aspect-[16/9]` — the
same frame, so what the admin sees is what the patient gets. `aspect-[16/7]` is gone.

## Step 3 — FAQs show a fixed three rows and never resize the column

`pages/portal/dashboard.tsx`: the FAQ preview list is capped by count, not by height —
`portalFaqs.slice(0, FAQ_PREVIEW_COUNT)` with `FAQ_PREVIEW_COUNT = 3`, rendered as a plain bordered
`<ul>`. Because the number of rows is fixed, the card's height cannot depend on how many FAQs the admin
published, so it cannot stretch the right column and resize the Our Doctors card next to it. Everything
past the third question is one tap away behind **View All**, which is why the list no longer scrolls.
The loading and empty states are `flex-shrink-0`.

Two earlier attempts are worth recording. `flex-1` on the `<ul>` was wrong: the aside's height is
content-driven, so a flex-basis list simply took its content height and the grid row grew with it. A
two-row `max-h-[84px]` box with `overflow-y-auto` did fix the height, but the user asked for three visible
questions and pointed out that a scrollbar inside a card with a View All button is doing the same job
twice. The count cap is what makes the height definite without the scroll.


## Step 3b — outcomes are toasts, not page banners

`pages/portal/appointments.tsx` used to write the booking and cancellation confirmations into a `notice`
state rendered as a green banner above the tabs. It stayed until the patient navigated away, which read as
a permanent status on a row that had already moved on. Both now call the house `useToast()`
(`@/hooks/use-toast`, `<Toaster />` is mounted once in `App.tsx`, viewport is bottom-right) with
`duration: TOAST_DISMISS_MS = 5_000`, so the message names the reference, sits in the corner, and removes
itself. The amber *"online booking is not available"* notice stays in the page body — that one is a
condition, not an event.

---

## Step 4 — booking reports what actually happened

The false error was a field-name mismatch, not a failed write. ShanScheduler answers
`{ success: true, appointment }` where `appointment` is `mapPublicAppointment(row)` — **lower-case keys
only** (`reference`, `status`, `date`, …). The Portal read `appointment.AppointmentReference`, got
`undefined`, and returned *could not be reached* after the row was committed. The booking was real; the
error was ours.

`artifacts/api-server/src/lib/scheduler-api.ts`:

- `SchedulerBookingResult` is `{ ok: true; reference; id } | { ok: false; reason }`, and `reference`
  comes from `appointment.reference` (with the old spelling kept as a fallback);
- a booking gets `SCHEDULER_BOOKING_TIMEOUT_MS`, default **20 000** — it runs a HIS lookup, an
  availability build, a transaction and an audit insert, so the 8 s read timeout was too tight for it.

`artifacts/api-server/src/routes/portal.ts` then treats a transport failure as *unknown*, not *failed*:
`findBookedAppointmentReference()` re-reads the patient's own rows for a pending row matching that
doctor and date, and if it finds one the patient gets a 201 with the real reference instead of being
invited to retry and create a duplicate.

## Step 5 — confirmed means confirmed

`pages/portal/appointments.tsx`:

- `statusMeta()` labels `confirmed` as **Confirmed** (green) instead of folding it into "Upcoming";
- `timeLabel()` shows the clinic's exact time when there is one, *"Time to be confirmed by the clinic"*
  only while the row is still pending, and plain **Confirmed** when the secretary confirmed without
  assigning a time — the case in the reported screenshot;
- the list refreshes itself: `refetchInterval` is **10 s** while any upcoming row is pending and 60 s
  once the list is settled, with `refetchIntervalInBackground: false`. No reload, no button.
- an open details dialog follows that poll instead of freezing the card that was clicked: `liveDetails`
  re-resolves the row by `reference` from all three buckets, so **View Details** flips to *Confirmed* (and
  to the assigned time) while it is on screen.

## Step 6 — notifications that actually fire

| Event | Type | Where it is written | Deduped by |
| --- | --- | --- | --- |
| Appointment booked / confirmed / cancelled | `appointment_update` | `syncAppointmentNotifications()` in `lib/portal-appointments.ts`, called from `GET /portal/appointments` and `GET /portal/overview` | `entity_key = "<reference>:<status>"` |
| Result released | `result_released` | already existed: `lib/notify-result-released.ts` from `routes/results.ts` and `lib/scheduled-release.ts` | `entity_id` = result id |
| Promotion published / reactivated | `promotion_published` | `lib/notify-promotion-published.ts` from `POST /admin/promotions` and the `isActive` patch | `entity_id` = promotion id |

- ShanScheduler is a different database with no push channel, so the **appointment read path is also the
  notification write path**: the same poll that shows the new status writes the bell entry. Only rows
  whose `Appointments.UpdatedAt` is within 3 days qualify, otherwise 13 months of history would flood the
  list on first load. `GET /portal/appointments` returns `notified`, and the page invalidates the
  `portal-notifications-*` queries when it is non-zero, so the badge moves in the same tick.
- The body wording is deliberately neutral ("Appointment … is cancelled") because a patient self-cancel
  and a clinic cancel look identical from the row.
- `entity_key` support was added to `insertNotificationsDeduped()` / `insertNotification()`, matching
  NULL against NULL so existing integer-keyed notifications keep deduping.
- Publishing a promotion fans out one row per active portal patient **behind** the admin response
  (`queuePortalPromotionNotification`), and deactivating or deleting a slide withdraws its entries with
  `deleteByEntity()`, so the bell never points at a banner that is no longer shown.
- `lib/notification-utils.ts` deep-links `appointment_update` → `/portal/appointments` and
  `promotion_published` → `/portal/dashboard`.

## Step 7 — cancel with a reason, on both sides

Every card in **Upcoming Appointments** now has the Cancel button (it was pending-only). Clicking it
opens a dialog with the appointment summary and a required **Reason for cancellation** textarea
(3–500 characters, live counter). Confirming calls
`POST /api/portal/appointments/cancel` `{ reference, reason }`.

Portal route (`routes/portal.ts`) proves ownership from this patient's own rows, then:

- already `cancelled` → 200 *"is already cancelled"* (idempotent, not an error);
- `completed`, `no-show`, or a date in the past → 409 `NOT_CANCELLABLE`;
- otherwise it calls the scheduler and, if that call fails on transport, **re-reads the row** before
  reporting failure — the same recovery as booking;
- writes the reason into `audit_logs` (`portal_appointment_cancel <ref> reason=<one-lined text>`).

ShanScheduler (`server/server.js`, `POST /api/appointments/cancel`) was changed as authorised:

- accepts `reason`, one-lines it and caps it at 500 characters;
- allows `pending` **and** `confirmed` (the clinic's own `confirmed → cancelled` transition already
  existed); `completed` / `no-show` / already-cancelled still get a clear 400;
- appends `Cancelled by patient: <reason>` to the existing `Appointments.Notes` column — **no schema
  change in ShanScheduler**, and the staff list endpoint already returns `notes` — and extends the
  `dbo.Logs` entry with the reason.

Secretary side (`client/src/pages/SecretaryPage.jsx`):

- the appointment detail dialog now has a **Notes** row (`white-space: pre-line`), so the reason reads on
  its own line under any earlier notes;
- an interval polls every **20 s** while the tab is visible and calls the existing `bump()`, which is what
  every list in that page already recomputes from. A portal booking or cancellation appears without
  anyone pressing Refresh. `client/dist` must be rebuilt (`npm run build --prefix client`); the server
  serves it from disk, so no scheduler restart is needed.

## Step 8 — the appointment emails, all from ShanScheduler

The Portal never mails an appointment: `routes/portal.ts` only calls the scheduler, and the Portal's own
`portal-email` module is used by access codes, Help & Support and password recovery. ShanScheduler owns
appointment mail because it owns the row and the address it was booked with
(`Appointments.PatientEmail`, validated on both sides before a booking is accepted).

Verified state before this step: only the secretary-confirmation email existed
(`sendAppointmentConfirmed`, fired from `PUT /api/appointments/:id/status`), and `POST /api/appointments`
carried the comment *"The confirmation email is sent when the secretary confirms"* — so a patient who
booked got nothing, and a patient who cancelled got nothing.

| Event | Mailer function | Sent from | Recipient |
| --- | --- | --- | --- |
| Booking request received (portal or the clinic's own form) | `sendAppointmentRequested` | `POST /api/appointments` | `PatientEmail` on the row |
| Clinic confirms | `sendAppointmentConfirmed` (already existed) | `PUT /api/appointments/:id/status` | same |
| Patient cancels (portal card, or Find Appointment) | `sendAppointmentCancelled` with `actor: 'patient'` | `POST /api/appointments/cancel` | same, plus the typed reason |
| Clinic cancels | `sendAppointmentCancelled` with `actor: 'clinic'` | `PUT /api/appointments/:id/status` | same |

`server/mailer.js` splits each notice into a pure `build…Email()` returning `{ subject, text }` and a thin
`send…()` wrapper, so the copy is unit-testable without SMTP
(`server/appointmentEmails.test.js`, 10 tests, added to `npm test`). Every send is fire-and-forget with
its own `.catch`: a dead SMTP server cannot fail a booking or a cancellation, matching the fail-soft rule
already in that file. The acknowledgement deliberately says *"still has to confirm"* and never
*"has been confirmed"* — an email that reads like a confirmation for an unconfirmed slot is worse than none.

---

## Decisions

- **Poll, do not push.** There is no SSE or WebSocket across the ShanScheduler boundary, and adding one
  would mean a long-lived connection through the scheduler's 30 s `req.setTimeout` and a second server.
  10 s while pending is well inside what the user called realtime and cannot miss a state the clinic can
  still change by hand.
- **Notes, not a new column, for the reason.** `Appointments.Notes` is already written and read by the
  secretary UI, so the reason is visible where the clinic already looks, without touching the scheduler schema.
- **`entity_key` instead of a status-history table.** Storing "last notified status" per appointment
  needs a table and a migration with real semantics. Encoding status into the dedupe key is the same
  column, and a re-issued transition is impossible because the scheduler only moves forward.
- **Banner rejection over silent cropping.** A portrait or 800 px source *could* be stretched to 1600 × 900,
  and the result is a slide nobody can read. The upload says no, and says why.
- **Result notifications were left alone.** They already fire from both release paths; the gap was
  appointments and promotions, which did not exist at all.

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-contract
pnpm.cmd --dir scripts run test-portal-appointments-page     # 11/11
pnpm.cmd --dir scripts run test-portal-promotions-faqs       # 12/12
pnpm.cmd --dir scripts run test-patient-notifications        # 14/14
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password
pnpm.cmd --dir scripts run test-doctor-notes-comments-expiry
pnpm.cmd --dir scripts run test-portal-switches-and-location
pnpm.cmd --dir artifacts/ace-results-portal run build
npm run build --prefix client        # in C:\Users\FILESERVER\Desktop\scheduler\scheduler
npm.cmd test --prefix server         # 69/69, includes appointmentEmails.test.js (10)
```

Manual pass, in this order:

1. Admin → Promotions and Updates → upload a landscape image: the preview is 16:9 and the standard size
   is stated. Upload a portrait or small image: it is refused with the reason.
2. Patient dashboard: the banner is taller, and FAQs and Our Doctors share a bottom edge; scroll the FAQ
   list inside its card.
3. Book an appointment: the dialog succeeds and names the reference. `ShanScheduler.dbo.Appointments` has
   one row; the secretary's list shows it within 20 s. The booked Gmail address receives
   *"Appointment request APT-… received"*.
4. Secretary confirms **without** a time: the patient's card flips to *Confirmed* and Time says
   *Confirmed*; with a time it shows `9:30 AM`. The bell receives "Appointment confirmed" without a reload,
   and the address receives the existing confirmation email.
5. Cancel from the card: the reason is required; the row shows Cancelled on the portal, and the secretary
   detail dialog shows `Cancelled by patient: …`. The address receives *"Appointment APT-… cancelled, as
   you requested"* with that reason.
6. Secretary cancels a visit: the patient receives the *cancelled by the clinic* wording instead — the two
   paths must not be confused.

---

## Deploy

Commit in `work/ae-candidate`, then **Resolve → Build (isolated) → Deploy to production** in the Manager.
Run **038** in SSMS against ACE_ResultsPortal first if the appointment bell entries are wanted on day one.
The scheduler needs a restart for `server.js` and `server/mailer.js` (the cancel endpoint and the booking
and cancellation emails) but only a client rebuild for the secretary UI.
