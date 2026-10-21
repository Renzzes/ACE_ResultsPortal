# Issue C — Staff Desk Archive RBAC Fix

**Date:** 2026-10-21  
**Investigation:** `docs/16-FOUR-ISSUES-ROOT-CAUSE-INVESTIGATION.md`  
**Status:** Implemented in source; **not deployed to production**

---

## Root cause and permission semantics

| Surface | Permission key (before) | Permission key (after) |
| --- | --- | --- |
| Admin Roles UI column “Archive” | `archive` | `archive` (unchanged) |
| Archive list / restore APIs | `archive` | `archive` (unchanged) |
| Staff Desk archive-result (PATCH `status=archived`) | **`results`** via `canMutateResultMetadata` | **`archive`** via `canArchiveResult` |
| Staff Desk Archive menu visibility | Coarse non-physician role | `user.permissions.archive` from `/api/auth/me` |

**Product decision (smallest change):** The Admin label `archive` governs both archive-list/restore **and** archive-result. The coarse `results` flag alone must not bypass a denied `archive` flag.

**Department model:** Roles such as `laboratory` / `radiology` are the department representation (no separate department-permission table). Scope checks (`canMutateResult` / category) remain unchanged.

**Default seeds:** Department roles ship with `results: true`, `archive: false`. After this fix, Staff Desk Archive is **hidden/denied** for those roles until an admin enables Archive for that role. Medical Records and Super Admin retain archive by default.

---

## Files changed

| File | Change |
| --- | --- |
| `artifacts/api-server/src/lib/rbac.ts` | `canArchiveResult` → `roleHasPermission(role, "archive")`; physician/patient denied |
| `artifacts/api-server/src/lib/formatters.ts` | `formatUser.permissions.archive` exposed to clients |
| `artifacts/ace-results-portal/src/lib/staff-permissions.ts` | `canArchiveResultsUi(role, permissions)` fail-closed on missing flag |
| `artifacts/ace-results-portal/src/pages/results/index.tsx` | Pass `auth.user?.permissions` into archive UI gate |
| `artifacts/ace-results-portal/src/pages/results/detail.tsx` | Same |
| `artifacts/ace-results-portal/src/pages/patients/detail.tsx` | Archive menu uses `canArchive` (not release coarse flag) |
| `lib/db/src/repos/role-permissions.ts` | `setRolePermissionsCacheForTests` for isolated tests |
| `lib/db/src/index.ts` | Export test helper |
| `scripts/src/test-rbac-authorization.ts` | Expectations updated for archive key |
| `scripts/src/test-archive-rbac-staff-desk.ts` | **New** regression suite |
| `docs/17-ARCHIVE-RBAC-FIX.md` | This report |

`routes/results.ts` already called `canArchiveResult` — no route change required beyond the helper semantics.

---

## Before / after behavior

| Scenario | Before | After |
| --- | --- | --- |
| Lab role, Admin Archive **denied**, Results allowed | Could archive from Staff Desk | **403** on API; Archive menu hidden |
| Lab role, Admin Archive **allowed** | Could archive | Can archive (UI + API) |
| Direct API PATCH archive without `archive` | Succeeded if `results` true | **403** established denial format |
| Release / upload | Unaffected | Unaffected |
| Archive list / restore | Already `archive` | Unchanged |

---

## Tests and build

```text
pnpm --filter @workspace/scripts run test-rbac
→ 9 pass

pnpm --filter @workspace/scripts exec tsx --test ./src/test-archive-rbac-staff-desk.ts
→ 9 pass

pnpm --filter @workspace/scripts run test-result-physician-copy
→ 31 pass

pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/ace-results-portal run typecheck
→ exit 0

pnpm --filter @workspace/ace-results-portal run build
pnpm --filter @workspace/api-server run build
→ exit 0
```

No live database, emails, or production archive operations.

---

## Remaining limitations / ops notes

1. After deploy, department roles with default `archive=false` lose Staff Desk archive until Admin enables **Archive** for that role (expected).  
2. Clients must refresh session (`/api/auth/me`) so `permissions.archive` is present; until then UI fail-closes (hides Archive).  
3. HTTP integration test against a running API with mocked DB was not added (would need non-prod server); unit + source contracts cover the gate.  
4. Issues A/B/D and password-reset email were **not** implemented in this phase.

---

## Production safety

- No production deployment  
- No production permission matrix edits  
- No real result archives  
- No patient data or document access  
- No scheduled-task / storage / `.env` changes  
