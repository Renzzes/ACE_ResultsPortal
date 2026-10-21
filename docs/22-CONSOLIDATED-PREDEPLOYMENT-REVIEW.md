# ACE Results Portal — Consolidated Pre-Deployment Review (Issues A–D + Staff Document Header)

**Date:** 2026-10-21  
**Mode:** Source review, automated regression, typecheck/build validation only  
**Production deployment:** Not performed (prohibited for this review)  
**Final recommendation:** `INCOMPLETE — REQUIRED VALIDATION UNAVAILABLE`

---

## 1. Review baseline

| Item | Value |
| --- | --- |
| Branch | `checkpoint/local-app-2026-10-15` |
| Commit (HEAD) | `8e145fc7feb71edf7b53dc83b7073c0928fe9fd4` (`8e145fc chore: drop excluded inherited paths from checkpoint tip`) |
| Working tree | **Dirty** — approximately **132** porcelain entries (modified + untracked) |
| Review actions | No reset, discard, rebase, commit, push, or production deploy |

### Reports read (all present)

- `docs/16-FOUR-ISSUES-ROOT-CAUSE-INVESTIGATION.md`
- `docs/17-ARCHIVE-RBAC-FIX.md`
- `docs/18-PATIENT-LIST-ASSIGNED-PHYSICIANS-FIX.md`
- `docs/19-PATIENT-PORTAL-DOCUMENT-ACCESS-FIX.md`
- `docs/20-RESULTS-TABLE-CHECKBOX-REMOVAL.md`
- `docs/21-STAFF-DESK-DOCUMENT-HEADER-ACCESS-CODE.md`

No missing report discrepancy. Implementation was cross-checked against the working tree, not assumed from docs alone.

### Files reviewed (A–E core)

**Issue A — Assigned Physicians**

- `artifacts/api-server/src/lib/portal-assigned-doctors.ts` (new)
- `artifacts/api-server/src/routes/patients.ts`
- `lib/db/src/repos/result-physicians.ts` (`listPhysicianIdsForPatients`, excludes `status = archived`)
- `artifacts/ace-results-portal/src/pages/patients/index.tsx`
- `scripts/src/test-patient-list-assigned-physicians.ts`

**Issue B — Results checkboxes**

- `artifacts/ace-results-portal/src/pages/results/index.tsx`
- `scripts/src/test-results-table-checkbox-removal.ts`

**Issue C — Archive RBAC**

- `artifacts/api-server/src/lib/rbac.ts` (`canArchiveResult` → `archive`)
- `artifacts/ace-results-portal/src/lib/staff-permissions.ts` (`canArchiveResultsUi`)
- `lib/db/src/repos/role-permissions.ts` (defaults)
- `scripts/src/test-archive-rbac-staff-desk.ts`
- `scripts/src/test-rbac-authorization.ts`

**Issue D — Portal document unlock**

- `artifacts/api-server/src/lib/portal-result-access.ts`
- `artifacts/api-server/src/lib/auth.ts` (unlock JWT)
- `lib/api-client-react/src/custom-fetch.ts` (`x-portal-result-unlock`)
- Portal UI: `results-unlock-dialog.tsx`, `result-preview.tsx`, `portal-results-access.ts`, `pages/portal/results.tsx`
- `scripts/src/test-portal-document-access-fix.ts`
- `scripts/src/test-result-document-access-codes.ts`
- `scripts/src/test-storage.ts`

**Staff document header**

- `artifacts/api-server/src/lib/result-print.ts`
- `artifacts/api-server/src/lib/staff-document-label.ts`
- `artifacts/api-server/assets/ace-logo.png` → copied to `dist/assets` on API build
- `artifacts/ace-results-portal/src/components/staff/document-preview.tsx`
- `artifacts/api-server/src/routes/results.ts` (`print-ready`)
- `scripts/src/test-staff-desk-document-header.ts`
- `scripts/src/test-print-ready-visual.ts`

### Unrelated / unreviewed working-tree material (do not ignore)

The same dirty tree also contains substantial material **outside** Issues A–E, including but not limited to:

- H6 / HIS credential and production-env scripts and docs (`docs/h6/*`, `scripts/*his*`, `scripts/apply-production-env.mjs`, OneClick / backup tooling)
- Messaging / care-team / portal session / SPA-fallback / activation changes
- Generated `dist/`, `node_modules` sync artifacts, `uploads-browser-test/`, binary docs (`.docx`), `attached_assets/`
- Untracked `artifacts/test-output/` helpers used during this review

**Impact:** Packaging or deploying “everything currently dirty” would ship unreviewed H6/HIS and other changes. This review does **not** authorize that bundle. Any controlled deployment must be scoped to reviewed A–E files (or a separately reviewed release set).

### Secrets / config

- No secrets, credentials, access codes, or patient identifiers are reproduced in this report.
- `RESULT_STORAGE_ROOT` (path-only sanitize, both `.env` and `.env.production`): **drive `D:\`**, leaf directory name **`storage`**, **3** path segments. Full path not printed.
- Review did **not** open or modify live patient files under that root.
- `artifacts/api-server/data/role-permissions.json` is **absent** → code **defaults** apply until Admin persists a matrix.

---

## 2. Combined diff summary

| Theme | Nature of change |
| --- | --- |
| A | Batched care-team ∪ non-archived result-physician IDs for `GET /patients`; dedupe by physician id; portal helper shares merge logic |
| B | Staff Results table: remove select-all / row checkboxes and selection-only state; keep filters, pagination, View, per-row Actions |
| C | Archive gated on dedicated `archive` permission (API + UI fail-closed); `results` alone insufficient |
| D | Short-lived result-scoped unlock JWT header accepted for portal download; grant bound to patient+result |
| E | Staff Print/Download use authorized print-ready PDF only (logo, ACE Medical Center Cebu, `Staff – <dept>`, per-result access code); no unstamped fallback on failure |
| Docs 16–21 | Investigation / fix write-ups for the five items |

Cross-cutting: document access (portal unlock vs staff print-ready reveal), result assignments (directory union vs admin care-team-only list), and RBAC (`archive` vs `results` / release / delete) remain separated by design.

---

## 3. Per-issue results

### A. Patients table — Assigned Physicians

| Check | Result |
| --- | --- |
| Care-team ∪ eligible result-assigned physicians | **Pass** — `listDirectoryAssignedPhysiciansForPatients` |
| Dedupe by stable physician id | **Pass** — union builder + tests |
| Archived / ineligible result assignments excluded | **Pass** — SQL `r.status <> N'archived'` |
| API contract compatible with FE `assignedPhysicians` | **Pass** — `{ id, name }[]` |
| No per-patient N+1 on directory page | **Pass** — batched care + result queries (+ optional users lookup) |
| Admin Patient Accounts / other assignment screens | **Pass** — Admin still uses `listAssignedPhysiciansForPatients` (care-team); intentional, not the directory union |

**Automated:** patient-list assigned-physicians + staff patients directory + cross-portal data-fixes suites — all passed (see §6).

### B. Results table — checkbox removal

| Check | Result |
| --- | --- |
| Header / desktop / mobile selection checkboxes absent | **Pass** (source + tests) |
| `selectedIds` / selection UI state removed | **Pass** |
| Search, filters, sort, pagination, page size remain | **Pass** (static/source contract tests) |
| View + individual Release / Archive / Delete remain | **Pass** — Actions still permission-gated |
| Backend selection APIs not removed | **Pass** — FE-only UX change |

### C. Archive RBAC

| Check | Result |
| --- | --- |
| API `canArchiveResult` requires `archive` | **Pass** |
| `results: true` alone does not authorize archive | **Pass** |
| Missing / malformed / unknown role fails closed | **Pass** (dept default `archive: false`; physician hard-denied) |
| UI `canArchiveResultsUi` prefers `permissions.archive`, else false | **Pass** |
| Release / delete / upload gates not broadened by this change | **Pass** (asserted in archive + rbac suites) |

**Operational note:** Default seeds leave Laboratory, Radiology, and Endoscopy with `archive: false`. That is intentional code default, not a test failure. See §5 for matrix and admin confirmation.

### D. Patient portal document access

| Check | Result |
| --- | --- |
| Unlock issues patient+result-scoped grant | **Pass** (source contract + synthetic tests) |
| FE attaches unlock via `x-portal-result-unlock` from URL-bound result | **Pass** |
| Expired / invalid / wrong-patient / wrong-result denied | **Pass** |
| Missing file → safe unavailable message (no path leak) | **Pass** |
| Missing auth not treated as successful unlock | **Pass** |
| Staff print-ready changes do not alter portal auth path | **Pass** (dedicated assertion in staff-header suite) |

Environment: isolated Node test runner with synthetic hashes/files — **not** live patient accounts or real documents.

### E. Staff Desk document header / Print / Download

| Check | Result |
| --- | --- |
| ACE logo bundled and present after API build | **Pass** — `artifacts/api-server/dist/assets/ace-logo.png` exists post-build |
| Title `ACE Medical Center Cebu` | **Pass** |
| `Staff – <department>` with safe fallbacks | **Pass** |
| Per-result access codes (not hardcoded sample) | **Pass** |
| Print and Download both use `/api/results/:id/print-ready` | **Pass**; Download uses `?download=1` |
| Missing code → 409; UI toast; **no** unstamped original fallback | **Pass** |
| Unauthorized denied | **Pass** (source + tests) |
| Page dimensions / multipage / landscape / scan wrap | **Pass** at unit/visual synthetic level |
| Access code not added to list/catalog plaintext | **Pass** |

**Limitation:** Automated visual tests prove bytes/text/PNG render for synthetic PDFs. They do **not** replace human review of clinical legibility on representative multipage scans in a non-prod desk session.

---

## 4. Cross-feature conflicts, regressions, security findings

| Finding | Severity | Notes |
| --- | --- | --- |
| Dirty tree mixes A–E with unreviewed H6/HIS/other work | **Process / deploy risk** | Do not ship the entire dirty tree as “this review” |
| Lab/Rad/Endoscopy `archive: false` by default | **Operational** | Staff without Admin `archive` will see archive denied — confirm policy before go-live |
| No `role-permissions.json` on disk | **Info** | Runtime uses code defaults until Admin saves matrix |
| Portal unlock + staff print-ready both touch result credentials | **No conflict found** | Separate headers / reveal path; tests assert independence |
| Checkbox removal vs archive RBAC | **No conflict found** | Archive remains per-row Action + API gate |
| Storage root points at `D:\…\storage` (3 segments) | **Config awareness** | Path-only review; do not point non-prod tests at live patient storage |

No blocking code defect identified in the five scoped requirements under automated + source review.

---

## 5. RBAC role-by-permission matrix (archive)

Source of truth for this review: `lib/db/src/repos/role-permissions.ts` **defaults** (`role-permissions.json` absent).

| Role | `results` (default) | `archive` (default) | Expected archive API (`canArchiveResult`) | Expected Staff Desk Archive UI |
| --- | --- | --- | --- | --- |
| `super_admin` | true | **true** | Allowed | Allowed (when permissions loaded) |
| `medical_records` | true | **true** | Allowed | Allowed |
| `laboratory` | true | **false** | **Denied** | **Denied** |
| `radiology` | true | **false** | **Denied** | **Denied** |
| `endoscopy` | true | **false** | **Denied** | **Denied** |
| `physician` | true* | false | **Denied** (hard deny) | **Denied** |
| `patient` | n/a | n/a | **Denied** | N/A |
| Unknown / missing role | dept default | false | **Denied** | **Denied** (fail closed) |

\*Physician still has coarse results-related defaults in the matrix helper but is excluded from staff archive/mutate paths by role checks.

**Requires administrator confirmation before production:**

1. Should Laboratory / Radiology / Endoscopy retain `archive: false` (current seed/default), or should any of them be granted `archive: true` via Admin Roles?
2. Confirm Medical Records and Super Admin remain the only day-one archive operators if dept roles stay denied.

This review **did not** change permissions to make tests pass.

---

## 6. Exact commands, counts, typecheck/build

**Environment:** Local developer workstation; Node `tsx --test` / `pnpm` workspaces.  
**Database:** Suites used for A–E are primarily **source-contract / synthetic / mocked** isolation. They are **not** genuine end-to-end against an isolated hospital non-prod stack with synthetic browser sessions.  
**SMTP / live storage / live SQL:** Not exercised for patient E2E in this review.

### 6.1 Consolidated regression (Issues A–E related)

```text
Command:
  pnpm --filter @workspace/scripts exec tsx --test `
    ./src/test-patient-list-assigned-physicians.ts `
    ./src/test-staff-patients-directory.ts `
    ./src/test-cross-portal-data-fixes.ts `
    ./src/test-archive-rbac-staff-desk.ts `
    ./src/test-rbac-authorization.ts `
    ./src/test-results-table-checkbox-removal.ts `
    ./src/test-portal-document-access-fix.ts `
    ./src/test-result-document-access-codes.ts `
    ./src/test-storage.ts `
    ./src/test-staff-desk-document-header.ts `
    ./src/test-print-ready-visual.ts

Working directory: scripts/
Exit status: 0
Counts: tests 93 | pass 93 | fail 0 | skipped 0
Log: artifacts/test-output/consolidated-regression.txt
```

Note: `test-archive-rbac-staff-desk` is present on disk but **not** yet wired as a named script in `scripts/package.json`; it was executed by direct path above.

### 6.2 Typecheck

```text
Command: pnpm run typecheck
Exit status: 0
Scope: libs (tsc --build) + artifacts/ace-results-portal + artifacts/api-server + scripts (incl. tsconfig.tests.json)
Log: artifacts/test-output/typecheck.txt

Command: pnpm --filter @workspace/api-client-react exec tsc -p tsconfig.json --noEmit
Exit status: 0
```

### 6.3 Production builds (affected packages)

```text
Command: pnpm --filter @workspace/ace-results-portal run build
Exit status: 0
Notes: Vite production client build succeeded (chunk-size warning only; sourcemap noise on UI primitives)

Command: pnpm --filter @workspace/api-server run build
Exit status: 0
Post-condition: artifacts/api-server/dist/assets/ace-logo.png = present (True)
Log: artifacts/test-output/api-build.txt / frontend-build.txt
```

Full monorepo `build:production` / assemble-dist was **not** required for this scoped validation and was not run as a production cutover.

### 6.4 Storage path sanitize (no secrets)

```text
Command: node artifacts/test-output/sanitize-storage-root.mjs
Exit status: 0
Result: .env and .env.production both resolve to drive D:\, leaf name "storage", 3 segments
```

---

## 7. Non-production end-to-end scenarios

**Isolated non-production environment with synthetic accounts, synthetic documents, and authorized test data:** **Not available / not used** for this review session.

Per safety rules, production and live patient storage were **not** improvised against.

| # | Scenario | Status |
| --- | --- | --- |
| 1 | Patient unlocks test result and opens same result in-session | **Not run** |
| 2 | Invalid code / expired / cross-patient / wrong-result token denied | **Not run** (covered partially by automated synthetic tests only) |
| 3 | Missing test file → unavailable message | **Not run** (automated unit coverage only) |
| 4 | Staff without Archive cannot archive (UI + API) | **Not run** (unit/RBAC only) |
| 5 | Staff with Archive can archive in isolated env | **Not run** |
| 6 | Patients table physician union without duplicates | **Not run** (automated source/union tests only) |
| 7 | Results search/filter/pagination/View/Actions without checkboxes | **Not run** (static suite only) |
| 8 | Staff Print/Download branded PDF + correct code + dept | **Not run** (synthetic PDF tests only) |
| 9 | Multiple synthetic multipage/scanned PDFs legible at desk | **Not run** (human visual) |
| 10 | Built API resolves logo in actual non-prod deploy layout | **Partial** — logo present under local `dist/assets` after build; **not** verified on a deployed non-prod host layout |

### Manual verification checklist (when isolated non-prod is available)

1. Use **synthetic** patient + staff accounts only; **synthetic** PDFs under a **non-prod** storage root (never live patient storage).
2. Unlock → open/download same result; confirm grant expiry denies after TTL.
3. Attempt wrong-patient and wrong-result unlock headers; expect denial.
4. Rename/remove synthetic file; expect unavailable-file UX (no path).
5. Log in as Lab/Rad with default permissions; confirm Archive hidden/denied; API PATCH archived → 403.
6. Log in as Medical Records / Super Admin (or role with `archive: true`); confirm Archive works **only** in non-prod.
7. Patients directory: care-team + result-only physicians, no duplicates, archived assignments absent.
8. Results page: no checkboxes; filters and per-row actions work.
9. Staff Print and Download: branded header, real department label, correct per-result code; 409 when code missing (no raw fallback).
10. Confirm deployed non-prod API process cwd/layout still finds `assets/ace-logo.png` beside the built entry.

---

## 8. Outstanding manual checks, dependencies, limitations

- **Blocking for READY:** Isolated non-prod E2E (§7) not completed.
- **Admin policy:** Confirm archive matrix for Lab/Rad/Endoscopy (§5).
- **Release packaging:** Separate reviewed file set from unrelated dirty-tree H6/HIS/other changes.
- **Human visual QA:** Clinical PDF legibility under real desk printers/viewers.
- **DB-backed HTTP integration** (`test-cross-portal-http-integration`, browser workflow) not required by the minimum suite list but remain available if a non-prod DB fixture exists — **not run** here to avoid live DB contact.
- Automated suites do not prove production Host/CORS/HIS readiness (out of A–E scope; H6 docs mark those separately).

---

## 9. Final recommendation

### `INCOMPLETE — REQUIRED VALIDATION UNAVAILABLE`

**Rationale**

- Source review of Issues A–D + Staff document header aligns with docs 16–21.
- Consolidated automated suites: **93/93 passed**.
- Typechecks and affected package production builds: **passed**; API logo asset present in `dist`.
- **No blocking code defects** found in the five scoped items under this review.
- **Required non-production end-to-end validation was not available** and was not executed against an authorized isolated environment.
- Working tree contains **large unrelated unreviewed changes**; readiness cannot be claimed for an uncontrolled full-tree deploy.

A `READY FOR CONTROLLED DEPLOYMENT` rating would additionally require: completed §7 checklist on isolated non-prod, admin confirmation of the archive matrix, and a **scoped** release package excluding unreviewed non–A–E changes.

---

*End of report. Review-only; no production deployment performed.*
