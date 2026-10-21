# Four Issues — Root-Cause Investigation (Read-Only)

**Date:** 2026-10-21  
**Scope:** Investigation only — no source, test, config, DB, or production changes  
**App:** ACE Medical Center – Cebu Results Portal (`artifacts/ace-results-portal` + `artifacts/api-server` + `lib/db`)

---

## A. Executive summary

| Issue | Root cause | Confidence | Severity | Suggested order |
| --- | --- | --- | --- | --- |
| **A** Assigned physicians wrong on Patients table | Patients **list** loads `patient_physicians` (care team / registration); Patient **Details** aggregates `result_physicians` from uploaded results. Different sources → dash / registration MD vs result assignees. | **Confirmed** | High (ops trust) | 2 |
| **B** Results table checkboxes | Selection UI in `pages/results/index.tsx` with `selectedIds`; no bulk action depends on it (display/count only). View/Actions independent. | **Confirmed** | Low (UX) | 4 |
| **C** Archive RBAC deny ignored on Staff Desk | Admin matrix key `archive` gates **list/restore archive**. Staff Desk **archive action** used `canArchiveResult` → **`results`** (fixed in source: now `archive`). See `docs/17-ARCHIVE-RBAC-FIX.md`. | **Confirmed** → **fixed in source (not deployed)** | **Critical** (authz) | **1** |
| **D** Unlock OK, open document fails | Unlock (`POST /portal/verify`) ≠ download (`GET /portal/results/:id/download` needs `X-Portal-Access-Code`) ≠ file stream (`GET /portal/file/:token` + disk). FE maps any failure to one toast. Likely: missing access-code header on download, or missing file under `RESULT_STORAGE_ROOT`. | **Likely** (multi-point) | High (patient access) | 3 |

**Remediation order:** C → A → D (with safe diagnostics) → B.

---

## Application structure (brief)

| Layer | Location |
| --- | --- |
| Frontend | React + Wouter, `artifacts/ace-results-portal` |
| Backend | Express, `artifacts/api-server/src/routes/*` |
| DB | SQL Server via `lib/db` repos |
| Authz | JWT `requireAuth` / `requirePortalAuth`; `lib/db` `roleHasPermission`; `api-server/src/lib/rbac.ts` |
| Result storage | `RESULT_STORAGE_ROOT` → `lib/db/src/result-files.ts` `getStoredFilePath` |
| Access codes | Per-result hash + email: `result-access-code.ts`; portal verify + header on download |
| Tests | `scripts/src/test-*.ts` (node assert); manager has separate xUnit suite |
| Deploy | Production app under `E:\ACERPTS\app` (out of scope here); no deploy in this phase |

---

## B. Evidence by issue

### Issue A — Assigned physicians

**Verified data flow**

1. **Patients table** (`artifacts/patients/index.tsx` ~384–439): column uses `physicianLabel(p.assignedPhysicians)`.  
2. **API** `GET /api/patients` (`routes/patients.ts` ~161–179): enriches with `patientsRepo.listAssignedPhysiciansForPatients`.  
3. **SQL** (`lib/db/src/repos/patients.ts` ~535–557): reads **`dbo.patient_physicians`** joined to `users`.  
4. **Patient Details** Assigned Physician section (`pages/patients/detail.tsx` ~271–287, ~671–706): builds `resultPhysicians` from each result’s **`assignedPhysicians`** (comment: “From uploaded result assignments”) — i.e. **`result_physicians`**.  
5. **Patient portal** (`portal-assigned-doctors.ts`): **union** of `patient_physicians` + non-archived `result_physicians`.  
6. **Sync** (`care-team-sync.ts`): on result assignment, `ensureCareTeamFromResultAssignment` upserts into `patient_physicians` (called from `routes/results.ts` on assign). Historical rows or registration-only physicians can still diverge from Details.

**Authoritative source recommendation**

- For consistency with Details + portal: Patients table should show the **same union** as `listPortalAssignedDoctors` (or at least distinct physicians from **`result_physicians`** for non-archived results, optionally merged with care team).  
- Do **not** treat registration-only `patient_physicians` as the sole list column if Details is result-driven.

**Gaps:** Live row sampling not performed (PHI). Whether care-team sync always ran for existing assignments not proven against DB.

---

### Issue B — Results checkboxes

**Verified**

- Component: `artifacts/ace-results-portal/src/pages/results/index.tsx`  
- State: `selectedIds` (`Set<number>`), `toggleAll` / `toggleOne` (~139–203)  
- UI: header select-all + per-row checkboxes (~495–545); mobile cards also (~440)  
- Footer text shows selection count (~661)  
- Archive/release/delete handlers take a **single** `id` from row Actions — **not** `selectedIds`  
- View button / openResult independent of selection  

**Minimal change:** Remove checkbox column + related state/helpers/highlight/count; leave filters, pagination, View, Actions intact.

**Gaps:** None material for UI removal.

---

### Issue C — Archive permission vs Staff Desk

**Authorization chain (verified)**

| Step | Location | Behavior |
| --- | --- | --- |
| Admin UI label “Archive” | `pages/admin/roles.tsx` COLS key **`archive`** | Saves to role_permissions / file |
| Effective permission load | `lib/db/.../role-permissions.ts` `roleHasPermission(role, key)` | Per **role** (lab/rad/… = department roles; no separate dept column) |
| List/restore archived | `canListArchive` / `canRestoreArchive` → **`archive`** | `rbac.ts` ~92–97 |
| **Staff Desk archive action** | PATCH result `status: "archived"` | `canArchiveResult` → `canMutateResultMetadata` → **`results`** (`rbac.ts` ~76–85; `routes/results.ts` ~728–735) |
| Staff FE visibility | `canArchiveResultsUi` / `canUploadResultsUi` | Any non-physician staff (`staff-permissions.ts` ~61–91) — **does not read `archive` or even live `results` flag** |

**Earliest point deny is lost:** Admin toggles **`archive`**, but archive-from-results checks **`results`**. Denying `archive` therefore does not block Staff Desk archive. Default dept seeds: `results: true`, `archive: false` — so labs can archive results while Archive page remains denied.

**Minimal secure correction (proposed, not applied)**

1. Backend: `canArchiveResult` should require `roleHasPermission(role, "archive")` (and keep department scope via existing `canMutateResult`). Decide product intent: either rename Admin column or split “Archive page” vs “Archive result”.  
2. Frontend: gate Archive menu with permission from `/api/auth/me` (or dedicated flag), not coarse role string alone.  
3. Tests: deny `archive` for laboratory → PATCH archive 403; allow → 200; FE hides action.

**Gaps:** Confirmed no per-department row beyond role; if ops meant a custom department role name, same key mismatch still applies.

---

### Issue D — Access code unlock then document open fails

**Verified flow**

1. Email / issue: `result-access-code.ts` (per-result hash + optional encrypt for staff).  
2. Unlock: `POST /api/portal/verify` with `{ accessCode, resultId }` (`portal.ts` ~394–458) → `{ unlocked: true }` — **does not** issue download JWT.  
3. FE stores code in **memory** (`setStoredPortalResultAccessCode`) and calls `openUnlockedDocument` (`portal/results.tsx` ~61–93, ~106–122).  
4. Download URL: `beginPortalResultDownload(id)` then `getPortalResultDownloadUrl` → `GET /api/portal/results/:id/download`.  
5. `customFetch` attaches `x-portal-access-code` when URL matches `/portal/results` (`App.tsx` sets getter; `custom-fetch.ts` ~395–402).  
6. Server re-checks code via `verifyPortalResultAccessCode` (`portal-result-access.ts`); on fail → **403** `RESULTS_LOCKED`.  
7. Success returns short-lived `/api/portal/file/:token`; token stream uses `getFilePath` / `existsSync` — missing file → **404** “File not found”.  
8. FE catch-all toast: “Authorization failed or the file is missing…” (`portal/results.tsx` ~85–89) — **does not distinguish** 403 vs 404 vs network.

**Most likely failure points (ranked by code support)**

| Hypothesis | Support | How to distinguish safely |
| --- | --- | --- |
| Download request missing/wrong `X-Portal-Access-Code` | Unlock does not persist server session unlock; download requires header + in-memory code + `beginPortalResultDownload` | DevTools: download status **403** + body `RESULTS_LOCKED` / `Access code required` |
| File missing / wrong `RESULT_STORAGE_ROOT` (e.g. D: vs E:) | `existsSync` 404; storage via env only | Staff can open same result? Metadata-only path resolve in logs without reading PDF; confirm env root **name** only |
| Ownership / not released | `canPortalAccessResult` | **404** “not found or not yet released” on download |
| Expired download JWT | Unlikely if open is immediate | **401** on `/portal/file/:token` |
| Error-handler opacity | Confirmed | Improve FE mapping by status/code (implementation phase) |

**D: vs E:** Code uses `RESULT_STORAGE_ROOT`, not a hardcoded D: path. Incorrect env would cause missing-file symptoms; not verified against production `.env` in this phase (secrets).

**Gaps:** No production network capture; no patient document open (forbidden).

---

## C. Recommended changes (not applied)

### A
- Change list enrichment to use the same helper as portal (`listPortalAssignedDoctors`) or batch `result_physicians` distinct physicians; update `physicianLabel` for multi-MD display.  
- Optional backfill/sync job for historical care-team rows (separate approval).

### B
- Delete selection state and checkbox UI from `pages/results/index.tsx` only.

### C
- Align `canArchiveResult` with Admin key `archive` (or split permissions clearly in Admin UI).  
- FE: use server permissions for Archive visibility.  
- Add API + UI tests for deny/allow.

### D
- Map API error codes to distinct toasts (locked vs missing file vs unauthorized).  
- Harden download path: ensure access code always attached; optional short-lived “unlock grant” server-side if product wants unlock without re-sending code header.  
- Ops check: `RESULT_STORAGE_ROOT` points at live E: storage; staff download of same file works.

---

## D. Regression tests needed

| Issue | Existing coverage | Needed |
| --- | --- | --- |
| A | Partial physician/copy tests | Assert `GET /patients` assigned list matches Details/portal union for fixture patient with result-only MD vs care-team-only MD |
| B | None specific | UI/unit: no checkbox in Results table; Actions/View still work |
| C | `test-rbac-authorization.ts` asserts `canArchiveResult("radiology") === true` today | Flip expectation after fix; HTTP: role with `archive=false`,`results=true` → archive PATCH 403; `archive=true` → allowed |
| D | `test-result-document-access-codes.ts`, cross-portal locked download | FE or integration: after verify, download without header → 403; with header → 200; missing file → distinct error |

**Safe command for later (dev/isolated):**  
`pnpm` / `npx tsx` scripts under `scripts/src/` against a **non-production** API.  
**Not executed this phase:** would risk hitting live DB/mail/storage if pointed at production.

---

## E. Production safety

Confirmed for this investigation:

- No production deploy  
- No DB mutations, archives, password resets, access-code generation, or emails  
- No patient documents opened  
- No permission matrix changes  
- No source/test/config edits except **creating this report file**  
- No secrets or PHI printed  

---

## Deferred (same chat, not this phase)

Admin “Reset Portal Password” + optional email temporary password was also requested. **Not investigated or implemented here** per Phase 1 stop rule. Schedule as a separate implementation phase after this report is reviewed.
