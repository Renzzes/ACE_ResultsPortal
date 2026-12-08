# Admin Accounts — Revoke Staff/Doctor, Delete Patient Accounts and Records

**Date:** 2026-12-08
**Status:** Implemented in source; **not deployed to production**
**Scope:** Admin → Staff & Doctor management, Admin → Patient accounts, Staff/Doctor portal login

---

## Goal

Two separate things that were previously one blurry "deactivate" button:

1. **Revoke** a staff or doctor account. They can no longer sign in, every open session is
   closed, and on the next login attempt they see a popup: *"Your account is revoked. Contact
   the Administrator."* Their data is **not** deleted.
2. **Delete** patient portal accounts — one, or many selected at once. Deleting asks the
   operator to type `CONFIRM`, and a checkbox offers *"also delete this patient's records in the
   database"*. Ticking that checkbox raises a second heads-up dialog saying the record is
   permanently deleted and cannot be recovered.

Everything stays role-based.

---

## What changed

| File | Change |
| --- | --- |
| `artifacts/api-server/src/routes/auth.ts` | Password is verified before the revoked state is revealed; a revoked account gets `403` + `reason: "ACCOUNT_REVOKED"` instead of a plain `401 Invalid credentials`. |
| `artifacts/ace-results-portal/src/pages/access.tsx` | Modal for `ACCOUNT_REVOKED`, with the "records were not deleted" reassurance. |
| `artifacts/ace-results-portal/src/components/admin/accounts-manager.tsx` | "Deactivate" wording is now "Revoke account" / "Restore account" throughout (row action, status pill, confirm dialog, toasts). |
| `artifacts/ace-results-portal/src/components/admin/shared.tsx` | `StatusPill` takes `inactiveLabel`; `AdminTable` headers accept `ReactNode` so a select-all checkbox can be a column header. |
| `lib/db/src/repos/patient-deletion.ts` | New. FK-ordered hard delete: `snapshotPatient`, `deletePortalAccount`, `deleteClinicalRecord`. |
| `artifacts/api-server/src/lib/patient-delete.ts` | New. Body parsing (`CONFIRM`, 1–50 integer ids, no duplicates) and the two per-patient batch runners. |
| `artifacts/api-server/src/routes/patients.ts` | New `POST /api/patients/delete-accounts` and `POST /api/patients/delete-records`, both audited. |
| `artifacts/ace-results-portal/src/lib/admin-api.ts` | `deletePatientAccounts` / `deletePatientRecords`. |
| `artifacts/ace-results-portal/src/pages/admin/patients.tsx` | Row checkbox + select-all, bulk bar, per-row delete, the `CONFIRM` dialog and the cascade heads-up dialog. |
| `lib/api-spec/openapi.yaml` | `PatientDeleteInput`, `PatientDeleteRow`, `PatientDeleteOutcome` and both paths. |
| `scripts/src/test-admin-patient-delete.ts` | New suite, 10 tests. |
| `scripts/src/test-account-status.ts` | Login assertions updated to the `403 ACCOUNT_REVOKED` contract, plus a wrong-password case proving the reason is not leaked. |

No schema migration. No new columns.

---

## Decisions

**Revoked ≠ deleted, and the API says so.** Deactivating already closed sessions
(`authSessionsRepo.revokeAllForUser`) and blocked login, but the login response was identical to
a wrong password. Returning a distinguishable reason only *after* `comparePassword` succeeds means
an attacker cannot enumerate which usernames are revoked, while the real person always sees why
they are locked out.

**A patient delete cannot be a cascade.** Five NO_ACTION children of `dbo.patients`
(`results`, `message_threads`, `physician_patient_notes`, `patient_physicians`,
`patient_support_requests.matched_patient_id`) and six NO_ACTION children of `dbo.users`
(`messages`, `message_participants`, `message_threads.created_by_id`, `notifications`,
`auth_sessions`, `patients.portal_user_id`) were verified against `sys.foreign_keys` on the live
database. `message_threads.created_by_id` is NOT NULL, so deleting a patient login also has to
remove the threads that login opened — which is why the account mode is an ordered delete and not
`DELETE FROM users WHERE id = @id`.

**Two endpoints, two grants.** Deleting a portal login is a data-entry cleanup that Medical
Records does today, so it follows `canDeletePatients` (super_admin + medical_records, with the
department membership gate per patient). Erasing the clinical record is irreversible, so it is
super_admin only, with no membership fallback.

**Rows first, bytes second.** `deletePatientClinicalRecords` unlinks result PDFs and sealed
identity evidence only after the transaction commits, so a rollback mid-batch never destroys
readable evidence. Each patient runs in its own transaction: one bad row cannot roll back a
50-patient batch, and the response is split into `deleted` / `skipped` / `failed` per patient.

**`confirm` is checked, not trusted.** `parsePatientDeleteBody` rejects anything but the literal
`CONFIRM`, an empty array, more than 50 ids, non-integers and duplicates. `"*"` is rejected — there
is no implicit "delete everything" path in the API at any level.

---

## How to test

```bash
cd scripts
ACERPTS_ROOT="E:/ACERPTS/app" npx tsx --test ./src/test-admin-patient-delete.ts   # 10 tests
ACERPTS_ROOT="E:/ACERPTS/app" npx tsx --test ./src/test-account-status.ts         # 7 tests
ACERPTS_ROOT="E:/ACERPTS/app" npx tsx --test ./src/test-admin-patient-accounts.ts # 13 tests
npx tsx --test ./src/test-openapi-contract.ts                                     # 7 tests
```

`test-openapi-contract.ts` reads `lib/api-spec/openapi.yaml` from the repo root, so it must run
**without** `ACERPTS_ROOT`.

---

## Known limits

- The cascade deletes `identity_captures` / `patient_identity_documents` by both `patient_id` and
  `patient_his_id`, because self-registration can leave evidence rows keyed only by HIS id. The
  sealed files are removed from `IDENTITY_EVIDENCE_ROOT` / `IDENTITY_DOCUMENT_ROOT` best-effort;
  a store error is logged, not surfaced, since the rows are already gone.
- Restoring a revoked account does not restore any session — the person logs in again. A deleted
  patient account or record cannot be restored from the portal at all; it needs a backup restore.
- Bulk delete is capped at 50 per request by design. There is no "delete all patients" action.
