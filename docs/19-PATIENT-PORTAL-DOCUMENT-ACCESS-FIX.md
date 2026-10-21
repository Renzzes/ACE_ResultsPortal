# Issue D — Patient Portal Document Open After Unlock Fix

**Date:** 2026-10-21  
**Investigation:** `docs/16-FOUR-ISSUES-ROOT-CAUSE-INVESTIGATION.md`  
**Status:** Implemented in source; **not deployed to production**  
**Live data:** No production DB, mail, storage, or patient documents accessed

---

## Confirmed root cause (code evidence)

Unlock and download were **two separate auth steps**, and the second step was fragile:

| Step | Behavior before fix |
| --- | --- |
| `POST /api/portal/verify` | Validates document access code → `{ unlocked: true }` only — **no download grant** |
| FE | Stores plaintext code in **memory**; sets `activeDownloadResultId` via `beginPortalResultDownload` |
| `customFetch` | Sends `X-Portal-Access-Code` only when getter returns a code **and** `activeDownloadResultId` is set |
| `GET /api/portal/results/:id/download` | Re-requires header; missing → **403** `RESULTS_LOCKED` |
| FE toast | Catch-all: “Authorization failed or the file is missing…” (same for 403/404/401) |

**Evidence that unlock-success + open-failure matches this defect**

1. Verify does not issue a download JWT (`portal.ts` verify handler).  
2. `getPortalAccessCodeForRequest()` previously returned `null` unless `beginPortalResultDownload` had set module state — React Query View/Download and “unlocked” UI state without in-memory credentials could omit the header.  
3. Dashboard could call `openResultDocument` when only `unlockedResultIds` was true (no stored code).  
4. The reported toast text is **exactly** the download `catch` string in `pages/portal/results.tsx` / `dashboard.tsx` — not the file-viewer missing-file UI.

**Not confirmed against production:** whether a specific patient’s failure was missing header vs missing file under `RESULT_STORAGE_ROOT`. Missing-file is now a distinct `FILE_MISSING` path; ops should still confirm the configured storage root (drive letter only; no secrets) in a non-production check if file issues persist after deploy.

---

## Fix

1. **Short-lived unlock grant** (`type: portal_result_unlock`, 15m) issued on successful verify — bound to `patientId` + `resultId`. Returned as `unlockToken` (not a plaintext code).  
2. **Download** accepts either `X-Portal-Access-Code` **or** `X-Portal-Result-Unlock` (grant must match session patient + result).  
3. **FE** stores the grant in memory; `customFetch` attaches both headers using **URL-parsed result id** (no longer depends solely on `beginPortalResultDownload`).  
4. **View** only when grant/code is present; otherwise re-open unlock dialog.  
5. **Distinct API/UI errors:** `RESULTS_LOCKED`, `FILE_MISSING`, `DOWNLOAD_TOKEN_INVALID`, `RESULT_UNAVAILABLE` — no storage paths in patient messages.  
6. Download checks `storedFileExists` before issuing file token.

Access-code verification remains mandatory for unlock. Ownership + `released` checks unchanged. Results directory is not public. No plaintext codes persisted to disk/logs.

---

## Files changed

| File | Change |
| --- | --- |
| `artifacts/api-server/src/lib/auth.ts` | `signPortalResultUnlockToken` / `verifyPortalResultUnlockToken` |
| `artifacts/api-server/src/lib/portal-result-access.ts` | Dual-header verify; error constants |
| `artifacts/api-server/src/routes/portal.ts` | Verify returns `unlockToken`; download/file distinct codes + file existence check |
| `artifacts/api-server/src/routes/portal-messages.ts` | Pass `patientId` into verify helper |
| `lib/api-client-react/src/custom-fetch.ts` | Pass URL to getter; set unlock + access-code headers |
| `lib/api-client-react/src/index.ts` | Export `PortalResultRequestAuth` |
| `artifacts/ace-results-portal/src/lib/portal-results-access.ts` | Unlock token memory; URL-bound auth; error mapper |
| `artifacts/ace-results-portal/src/App.tsx` | Wire structured auth getter |
| `artifacts/ace-results-portal/src/pages/portal/results.tsx` | Credential-gated open; distinct toasts |
| `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx` | Same |
| `scripts/src/test-portal-document-access-fix.ts` | New regression suite |
| `scripts/package.json` | Script entry |
| `docs/19-PATIENT-PORTAL-DOCUMENT-ACCESS-FIX.md` | This report |

---

## Security behavior preserved

- Portal JWT required for verify + download  
- Per-document access code still required to obtain unlock grant  
- Unlock grant scoped to patient + result, short TTL  
- File stream still uses short-lived download JWT; path confined via `getStoredFilePath` / `assertInsideRoot`  
- Cross-patient and cross-result grants rejected  
- Unreleased/archived remain denied via `canPortalAccessResult`  
- No public static exposure of `RESULT_STORAGE_ROOT`

---

## Tests and build

```text
pnpm --filter @workspace/scripts run test-portal-document-access-fix
→ 9 pass

pnpm --filter @workspace/scripts run test-result-document-access-codes
→ 9 pass

pnpm --filter @workspace/scripts run test-storage
→ 15 pass

pnpm --filter @workspace/scripts run test-cross-portal-data-fixes
→ 6 pass

pnpm --filter @workspace/api-client-react exec tsc -p tsconfig.json
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/ace-results-portal run typecheck
→ exit 0

pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/ace-results-portal run build
→ exit 0
```

`test-document-access-e2e` (DB/SMTP harness) was **not** run against live systems in this phase.

---

## Operational verification still needed (non-production)

1. After deploy: unlock a **test** document → open succeeds without re-entering the code in the same session.  
2. Confirm `RESULT_STORAGE_ROOT` points at the live results volume (path/drive only; do not log secrets).  
3. Staff download of the same fixture file succeeds when the file exists.  
4. Intentionally wrong code / other patient’s result remain denied.

---

## Confirmation

**No production deployment, configuration change, password reset, email send, or real patient data modification occurred.**
