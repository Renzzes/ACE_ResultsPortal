# Patient Portal — Document Cards, Our Doctors Directory, Any-Password Patients

**Date:** 2026-12-23
**Status:** Implemented in source; **not deployed to production**
**Superseded in part:** Goal item 1 and the *"Passwords are relaxed for patients only"* decision below
describe the rule as of this commit. `docs/34-PASSWORD-MIN-EIGHT-AND-MOBILE-ART.md` raises the patient floor
to 8 characters on every surface; the rest of this document still holds.
**Scope:** Patient dashboard, Admin → Our Doctors (new), patient registration / password reset

---

## Goal

Three changes the previous build did not have:

1. **Any password for patients.** Registration and an admin resetting a patient's portal
   password accept whatever the patient (or staff) types. Staff and doctor accounts keep their
   own strength rules.
2. **No more "Unlock & View Results" button.** The documents themselves sit in the
   *Your Diagnostic Results* container as cards, and clicking a card runs exactly the unlock
   flow the button used to run. UI change only — access codes, grants, re-locking and the
   identity capture are untouched.
3. **Our Doctors.** A curated directory (Profile + Specialty, no schedule) that admin maintains
   and the portal shows under the dashboard. Empty directory renders the provided illustration
   with "No Doctors Available".

---

## What changed

| File | Change |
| --- | --- |
| `artifacts/api-server/src/lib/portal-password-policy.ts` | Only "a password is required, max 128" remains. |
| `artifacts/api-server/src/lib/portal-registration.ts` | `isStrongPassword` accepts any 1–128 character value. |
| `artifacts/api-server/src/routes/patients.ts` | `POST /patients/:id/reset-portal-password` rejects empty/oversized only. |
| `artifacts/ace-results-portal/src/pages/register.tsx` | Zod schema: `min(1)`, `max(128)`, no character-class regexes. |
| `artifacts/ace-results-portal/src/components/admin/account-dialog.tsx` | `PasswordDialog` gains `minLength` and `hint` props (defaults unchanged: 8). |
| `artifacts/ace-results-portal/src/pages/admin/patients.tsx` | Patient reset uses `minLength={1}`, `STRONG_PASSWORD` deleted. |
| `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx` | `DiagnosticDocumentCard` grid replaces the row list, `PortalDocumentPickerDialog` and the hero button deleted, Our Doctors container + `AllDoctorsDialog` added. |
| `artifacts/ace-results-portal/src/pages/admin/our-doctors.tsx` | New page: add / edit / activate / delete, photo upload, search. |
| `artifacts/ace-results-portal/src/components/layout/admin-layout.tsx` | "Our Doctors" sidebar link under Clinical operations. |
| `artifacts/ace-results-portal/src/App.tsx` | `/admin/our-doctors` route, `super_admin` only. |
| `artifacts/ace-results-portal/src/lib/admin-api.ts` | `OurDoctorItem` + the five client calls. |
| `artifacts/api-server/src/routes/admin.ts` | `GET`/`POST /admin/our-doctors`, `PATCH`/`DELETE /admin/our-doctors/:id`. |
| `artifacts/api-server/src/routes/portal.ts` | `GET /portal/doctors` (active entries only). |
| `artifacts/api-server/src/lib/formatters.ts` | `formatOurDoctor`. |
| `lib/db/src/repos/hospital-doctors.ts` | New repo, reads `dbo.hospital_doctors`, no DDL. |
| `docs/migration/sql/034_create_hospital_doctors.sql` | New table, **run manually in SSMS**. |
| `lib/api-spec/openapi.yaml` | `OurDoctor` schema, `OurDoctorsMissing` response, five paths. |
| `scripts/src/test-our-doctors-and-portal-password.ts` | New suite, 6 tests. |
| `scripts/src/test-portal-recovery-security.ts` | Recovery now asserts "empty rejected, anything else accepted". |

---

## Decisions

**`hospital_doctors` is not a user, not a physician link.** The directory stores free-text
name and specialty plus an optional data-URL photo. It never references `dbo.users` or
`FK_psDatacenter`, so adding or deleting an entry cannot change which doctor a result belongs
to, and result attribution still comes only from the authenticated account's `FK_psDatacenter`.
LiveDB_ACE is not queried by this feature.

**No runtime `CREATE TABLE`.** Earlier drafts of this feature created the table on first use.
That was removed: every other schema change in this project is a numbered SQL file the
administrator runs in SSMS, and the portal's SQL login is not supposed to hold DDL rights. The
admin routes answer `503` with the migration filename instead, and the portal endpoint returns an
empty list so the dashboard shows its empty state rather than an error.

**Migration number 034, not 020.** `020_create_hospital_doctors.sql` from the draft collided with
the existing `020_patient_access_code_request_email.sql`.

**Photo is validated, not trusted.** `photoDataUrl` must match
`data:image/(jpeg|jpg|png|webp);base64,…` and stay under 700 KB. The browser helper
`fileToPhotoDataUrl` already downscales to 512 px JPEG before upload, so this is the server-side
guard against an arbitrary string reaching `<img src>` (a `data:text/html` or `javascript:` value
would not match the pattern). Express body limit is 1 MB, so oversized payloads fail earlier.

**Cards show five documents.** `Showing 5 of N` matches the container; "View all" still goes to
My Results. The lock badge on each card reads from `hasPortalResultGrant(result.id)`, the same
session grant store the button flow wrote to — unlocking one document does not unlock the rest,
and a grant that expires re-locks that card on the next click.

**Passwords are relaxed for patients only.** The staff create/reset dialog keeps its 8-character
default, and the forced change on first staff login is unchanged. `isValidPortalPassword` is used
by portal registration, activation, recovery confirm and portal change-password — all patient
paths — so the staff login surface is unaffected.

**Our Doctors lives in the left workspace column**, directly under *Your Diagnostic Results*, not
as a full-width row below the two-column grid. A full-width row steals the height the grid is
given, which hides Appointments, Messages and Need Help.

**No nested scrollbars on the dashboard.** The results container holds the hero on the left and
the document cards on the right inside the *same* card — the cards are not wrapped in a second
"Available Documents" panel. Everything sizes to its content (`flex-shrink-0`, no `min-h-[20rem]`
floor) and the dashboard drops `PatientLayout`'s `fill` mode, so the page flows and `<main>` is the
only scroll region instead of the card, the left column and the sidebar each scrolling on their own.

---

## Setup before deploying

1. In SSMS, on **ACE_ResultsPortal** only, run
   `docs/migration/sql/034_create_hospital_doctors.sql`. It is guarded and safe to re-run.
2. Deploy the new build. Admin → Our Doctors appears in the sidebar; add the doctors the portal
   should list.
3. Until step 1 is done the admin page shows the "run migration 034" message and the portal
   container shows the empty state. Nothing else breaks.

---

## Verification

- `pnpm run typecheck` and `pnpm run build` clean.
- `pnpm --dir scripts run test-contract` — 7/7, including the five new documented paths.
- `pnpm --dir scripts run test-our-doctors-and-portal-password` — 6/6.
- `pnpm --dir scripts run test-portal-recovery-security` — 10/10.
- `test-result-document-access-codes`, `test-portal-switches-and-location`,
  `test-doctor-notes-comments-expiry`, `test-identity-capture` — unchanged and passing.
