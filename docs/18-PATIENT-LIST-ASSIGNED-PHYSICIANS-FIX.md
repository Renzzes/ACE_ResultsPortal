# Issue A — Patients Table Assigned Physicians Fix

**Date:** 2026-10-21  
**Investigation:** `docs/16-FOUR-ISSUES-ROOT-CAUSE-INVESTIGATION.md`  
**Status:** Implemented in source; **not deployed to production**  
**Live data:** No production database reads/writes; no deployment; no schema changes

---

## Root cause

| Surface | Source before fix |
| --- | --- |
| Patients table (`GET /api/patients` enrichment) | `patient_physicians` only (`listAssignedPhysiciansForPatients`) |
| Patient Details Assigned Physician | Aggregated from uploaded results’ `result_physicians` |
| Patient portal Assigned Doctors | Union of care team + non-archived `result_physicians` |

Registration-time care-team rows (or an empty care team) could therefore diverge from physicians assigned on uploaded results, producing a dash or a different name than Details/portal.

---

## Fix strategy

Reuse the **same merge semantics** as `listPortalAssignedDoctors`, exposed as a **batched** directory helper so Staff Desk list enrichment stays O(1) queries relative to page size:

1. `patientsRepo.listAssignedPhysiciansForPatients(patientIds)` — one care-team query  
2. `resultPhysiciansRepo.listPhysicianIdsForPatients(patientIds)` — one distinct non-archived result-physician query  
3. `usersRepo.findUsersByIds(missingIds)` — at most one users lookup for result-only IDs  

Pure merge: `buildAssignedPhysicianUnion` (dedupe by physician **id**; care-team always kept; result-only kept if `isActive` and `role === "physician"`; archived results never enter the ID set because SQL filters `r.status <> N'archived'`).

**Why not call `listPortalAssignedDoctors` per row?** That would be an N+1 (care team + result IDs + users per patient). The shared pure merge + batched loaders keep portal and directory aligned without per-row round trips.

**Not changed:** registration/`patient_physicians` writes, result assignments, care-team sync, schema, Admin patient-accounts enrichment (still care-team-only; out of Staff Desk Patients scope), Archive RBAC, access codes, downloads.

---

## Files changed

| File | Change |
| --- | --- |
| `lib/db/src/repos/result-physicians.ts` | Add `listPhysicianIdsForPatients`; single-patient helper delegates to it |
| `artifacts/api-server/src/lib/portal-assigned-doctors.ts` | Extract `buildAssignedPhysicianUnion`; add `listDirectoryAssignedPhysiciansForPatients`; portal helper uses shared merge |
| `artifacts/api-server/src/routes/patients.ts` | `GET /patients` enrichment uses directory batched helper |
| `artifacts/ace-results-portal/src/lib/staff-patients-api.ts` | `assignedPhysiciansEmptyLabel` / `assignedPhysicianDisplayNames` helpers |
| `artifacts/ace-results-portal/src/pages/patients/index.tsx` | Stacked physician names in table; compact comma list on mobile cards; empty `—` |
| `scripts/src/test-patient-list-assigned-physicians.ts` | New regression suite |
| `scripts/package.json` | `test-patient-list-assigned-physicians` script |
| `docs/18-PATIENT-LIST-ASSIGNED-PHYSICIANS-FIX.md` | This report |

---

## UI behavior (multiple physicians)

- **Desktop table:** one truncated name per line (`space-y-0.5`), keyed by physician id; full comma-separated list in `title`.  
- **Mobile cards:** single truncated line with comma-separated names.  
- **No physicians:** existing `—` empty state.

API contract for `assignedPhysicians: { id, name }[]` is unchanged.

---

## Tests and build

```text
pnpm --filter @workspace/scripts run test-patient-list-assigned-physicians
→ 9 pass
  (result-only; care-team-only; union/dedupe; multi-result once; archived SQL + inactive skip;
   empty dash; multi-name UI; batched/no N+1; portal shared merge)

pnpm --filter @workspace/scripts run test-staff-patients-directory
→ 4 pass

pnpm --filter @workspace/scripts run test-cross-portal-data-fixes
→ 6 pass

pnpm --filter @workspace/db exec tsc -p tsconfig.json
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/ace-results-portal run typecheck
→ exit 0

pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/ace-results-portal run build
→ exit 0
```

No live database, no production config changes, no deploy.

---

## Unresolved / follow-ups

1. **Admin Patient Accounts** (`GET /admin/patient-accounts`) still enriches with care-team only — intentional scope limit; align later if that column should match Staff Desk.  
2. **`hasPhysician` list filter** already used the care-team ∪ non-archived result SQL before this fix; display enrichment now matches that filter semantics.  
3. Historical rows where care team and result assignees still differ are **display-only** corrected; no backfill of `patient_physicians`.  
4. Deploy of this + Issue C (`docs/17`) remains a separate production step.

---

## Confirmation

**No production deployment or live data modification occurred in this phase.**
