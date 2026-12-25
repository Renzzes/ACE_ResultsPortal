# Eight-character floor on every account, faded results art on phones

**Date:** 2026-12-25
**Status:** Implemented in source; **not deployed to production**
**Depends on:** `docs/26-OUR-DOCTORS-AND-PATIENT-PASSWORD.md` (which relaxed patient passwords),
`docs/33-PORTAL-DOCTOR-PORTRAITS.md`
**Scope:** `artifacts/api-server/src/lib/{portal-password-policy.ts,portal-registration.ts}`,
`artifacts/api-server/src/routes/patients.ts`,
`artifacts/ace-results-portal/src/pages/{register.tsx,recover.tsx,admin/patients.tsx,portal/change-password.tsx}`,
`artifacts/ace-results-portal/src/pages/portal/dashboard.tsx`,
`scripts/src/test-our-doctors-and-portal-password.ts`, `scripts/src/test-portal-recovery-security.ts`

---

## Goal

One password rule everywhere — at least **8 characters**, and **nothing else**: no uppercase, digit or symbol
requirement, applied to Patient Portal, Admin, Staff and Doctor, across registration, recovery, admin reset
and change-password. Separately, the *Your Diagnostic Results* artwork must not sit on top of the paragraph
text on a phone.

---

## Step 1 — the policy is one length check

`lib/portal-password-policy.ts` is the single definition:

```ts
export const PORTAL_MIN_PASSWORD_LEN = 8;
export const PORTAL_MAX_PASSWORD_LEN = 128;
export const PORTAL_PASSWORD_REQUIREMENTS_MSG =
  `Password must be at least ${PORTAL_MIN_PASSWORD_LEN} characters.`;
```

`isValidPortalPassword` compares against those two constants and nothing more. There is no regex anywhere:
the file is asserted free of `/\d/.test`, `[A-Z]` and the word "special", so a passphrase of letters only —
or letters, spaces and symbols — passes as typed.

That one function already gates every patient path, so the floor propagates without touching the routes:

| Surface | Reached through |
| --- | --- |
| Registration (`POST /portal/register`) | `portal-registration.ts` → `isStrongPassword`, now an alias of `isValidPortalPassword` instead of a second copy of the rule |
| Account activation | `portal-activation.ts` |
| Recovery confirm (forgot password) | `portal-recovery.ts` |
| Patient change password | `routes/portal.ts` |
| Support-assisted reset | `patient-support.ts` |
| Admin resetting a patient | `routes/patients.ts` → now calls `isValidPortalPassword` rather than its own `!newPassword || length > 128` check |

Staff, admin and doctor accounts were already at eight: `CreateUserBody`, `ResetUserPasswordBody` and
`ChangePasswordBody` carry `minLength: 8` in `lib/api-spec/openapi.yaml` and the generated zod, and
`routes/users.ts` answers *"Password must be at least 8 characters"*.

**The OpenAPI contract already said eight.** `PortalAccountRegistration.password` and the recovery confirm
body both document `minLength: 8, maxLength: 128`. The server was the outlier that accepted one character, so
this change brings the implementation back in line with the published spec — no spec or generated-code edit.

**Sign-in is deliberately not length-gated.** Login accepts whatever is stored, so accounts created while the
floor was 1 keep working; only the surfaces that *set* a password enforce it. `login.tsx` is asserted to
contain no `minLength` at all.

## Step 2 — the same floor in the client, so nobody types twice

| File | Change |
| --- | --- |
| `pages/register.tsx` | zod `.min(1, "Password is required")` → `.min(8, "Password must be at least 8 characters")`, `minLength={8}` on the input, and a `<FormDescription>`: *"At least 8 characters. No symbol or number is required."* |
| `pages/recover.tsx` | the reset step rejects a short entry before the round trip, with the same hint under the field |
| `pages/portal/change-password.tsx` | same guard and hint (it previously relied on the server's 400) |
| `pages/admin/patients.tsx` | the reset dialog drops its `minLength={1}` / empty-hint overrides and the *"Any password is accepted"* line, so it inherits the shared 8-character dialog |

Staff and doctor dialogs (`account-dialog`, `accounts-manager`, `users/new`, both `settings-dialog`s,
`forced-password-dialog`, admin and patient settings pages) already checked `length < 8` and are unchanged.

## Step 3 — results artwork on a phone

`LEAF_RESUTL_PATIENT_PORTAL1.png` is absolutely positioned inside the *Your Diagnostic Results* card, and on
a phone the text column sits underneath it. The illustration now renders at `opacity-30` below the `sm`
breakpoint and returns to `opacity-60` from `sm` up, so the desktop layout is pixel-identical to before.

---

## Decisions

- **One constant, not four copies.** `portal-registration.ts` had its own `isStrongPassword` with the same
  body as the policy. Aliasing the shared function means the next rule change lands in one place.
- **Length only.** The operator asked for a floor without complexity theatre: rules that force `A1!` produce
  `Password1!` everywhere, which is weaker than a remembered phrase of the same length.
- **Enforce at set, never at sign-in.** Gating login would lock out existing patients; gating creation only
  raises the floor going forward.
- **Hint text on every patient field.** A 400 from the server after the fact is a worse experience than one
  line of grey text before it, and it pre-empts "why is my password rejected".
- **Mobile-only opacity, not a mobile-only image.** Hiding the artwork on phones would be a visible design
  change the user did not ask for; dimming it keeps the composition and fixes the contrast.

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password   # 13/13
pnpm.cmd --dir scripts run test-portal-recovery-security          # 10/10 (mocked)
pnpm.cmd --dir scripts exec tsx --test ./src/test-openapi-contract.ts ./src/test-password-visibility.ts
pnpm.cmd --dir artifacts/ace-results-portal run build
```

`test-our-doctors-and-portal-password` has one test for the whole rule: the two constants and the message,
the absence of any complexity regex in the policy and in registration, the admin reset delegating to the
policy, the client guards in register / recover / change-password / admin-patients, the seven staff surfaces
that keep `length < 8`, `createUserBodyPasswordMin = 8` in the generated zod, `minLength: 8` in the spec, and
that `login.tsx` has no `minLength`.

`test-portal-recovery-security` previously asserted that recovery accepted `"weak"`. It now asserts the
opposite — `"weak"` is rejected, `"plainword"` (nine letters, no digits or symbols) passes, and 129
characters is still rejected.

The live-DB suites (`test-p1-credential-workflows`, `test-portal-auth`, `test-account-status`,
`test-patient-contact-support`, `test-portal-access-login`, `test-phase-h-workflow`) need the API on :5000 and
`DB_DATABASE`; they fail on `ECONNREFUSED` / `DB_DATABASE is required` in this environment both before and
after this change. Their password literals are all ≥8 characters, so none of them assert the old relaxed rule.

Manual pass:

1. Register a new patient account with a 5-character password → the form blocks it with the 8-character
   message before submitting; a 9-letter password with no digits or symbols is accepted.
2. Forgot-password reset: same two cases on the *Set Password* step.
3. Patient → Change password: short entry is refused client-side; the server refuses it too if the browser
   autocompletes something short.
4. Admin → Patients → reset a portal password: the dialog now requires 8 and says so.
5. Admin → Users / Staff / Doctor settings: unchanged, still 8.
6. Sign in with an account whose password is shorter than 8 → still works.
7. Phone (≤640 px) → patient dashboard: the leaf/document artwork behind *Your Diagnostic Results* is faint
   enough to read the paragraph. Resize to desktop: it is exactly as it was.

---

## Deploy

Commit in `work/ae-candidate`, then **Resolve → Build (isolated) → Deploy to production** in the Manager.
This one touches the **API server**, so deploy rather than shipping the SPA bundle alone. No migration.
