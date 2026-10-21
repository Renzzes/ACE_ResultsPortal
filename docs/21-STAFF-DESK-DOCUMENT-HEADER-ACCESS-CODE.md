# Staff Desk — ACE Branding + Document Access Code on Print/Download

**Date:** 2026-10-21 (finalized)  
**Status:** Implemented in source; **not deployed to production**  
**Reference UI:** User screenshot (layout only — not Admin Control wording or sample codes)

---

## Root cause

Staff Desk already had a print-ready path (`GET /api/results/:id/print-ready` → `buildPrintReadyPdf`), but the stamped header was minimal text only. It lacked the repository ACE logo, `Staff – <department>`, and a high-contrast **Document Access Code** panel. Download previously served the raw file (no header). An interim UI also **fell back** to the unstamped original when print-ready returned 409 — that silent fallback is now removed.

---

## Final workflow

| Action | Behavior |
| --- | --- |
| On-screen **preview** | Original file via `getResultDownloadUrl` (**unchanged**) |
| **Print** | Authorized `fetch` of `/api/results/:id/print-ready` → blob tab. On failure → toast only (no original-file fallback) |
| **Download** | Authorized `fetch` of `/api/results/:id/print-ready?download=1` → stamped PDF. On failure → toast only (no original-file fallback) |
| Missing access code | API **409**; UI: “Document access code required” — issue/regenerate before print/download |
| 401 / 403 / 404 | Distinct safe toasts (session / not authorized / unavailable) |
| Server stamp | `revealResultAccessCodeForPrint(result)` + `buildPrintReadyPdf` + `resolveStaffDocumentHeaderLabel(role)` |
| Access gate | `requireAuth` + `canAccessResult` |

Logo: `artifacts/api-server/assets/ace-logo.png` → `dist/assets` on API build.

Staff label: department `name` when resolved; else `Staff – Hospital Operations` / `Staff – Physician` / `Staff`. Never invents a fake department.

---

## Layout approach (pdf-lib)

1. Preserve each original page’s width × height (portrait and landscape).  
2. Scale content with `computeContentScaleBelowHeader(height) = (height − header) / height` so content fits **strictly below** the header (no 0.82 floor that could overlap on short pages).  
3. Draw scaled original content first, then the opaque header band on top.  
4. Multipage and mixed-orientation PDFs keep per-page dimensions; each page gets the same branded header + that result’s access code.  
5. Image uploads are wrapped into a letter PDF with the same header.

---

## Files changed (cumulative)

| File | Role |
| --- | --- |
| `artifacts/api-server/src/lib/result-print.ts` | Branded header; safe scale; header-over-content draw order |
| `artifacts/api-server/src/lib/staff-document-label.ts` | `Staff – <department>` |
| `artifacts/api-server/src/routes/results.ts` | `staffLabel`; `?download=1` |
| `artifacts/api-server/assets/ace-logo.png` | ACE logo |
| `artifacts/api-server/build.mjs` | Copy logo to `dist/assets` |
| `artifacts/ace-results-portal/src/components/staff/document-preview.tsx` | Print/Download require print-ready; `staffPrintReadyErrorMessage`; **no unstamped fallback** |
| `scripts/src/test-staff-desk-document-header.ts` | Layout, mapping, no-fallback, auth contracts |
| `scripts/src/test-print-ready-visual.ts` | Header text assertions |
| `docs/21-STAFF-DESK-DOCUMENT-HEADER-ACCESS-CODE.md` | This report |

---

## Access-code and authorization safeguards

- Code from per-result encrypted credential via `revealResultAccessCodeForPrint` only  
- Not on portal result catalog; not invented client-side  
- Distinct codes for distinct results (tested)  
- Unauthorized callers denied (`canAccessResult` / `denyAccess`)  
- Patient portal unlock/download unchanged (no print-ready coupling)

---

## Tests and build (finalization run)

```text
pnpm --filter @workspace/scripts run test-staff-desk-document-header
→ 13 pass
  (branding, staff label, distinct codes, no unstamped fallback, multipage,
   content preserved, layout portrait/landscape/mixed, image wrap,
   401/403/404/409 messaging, unauthorized route, portal isolation)

pnpm --filter @workspace/scripts run test-print-ready-visual
→ 4 pass

pnpm --filter @workspace/scripts run test-result-document-access-codes
→ 9 pass

pnpm --filter @workspace/scripts run test-portal-document-access-fix
→ 9 pass

pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/ace-results-portal run typecheck
→ exit 0

pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/ace-results-portal run build
→ exit 0
```

No live DB, mail, or patient files used.

---

## Remaining limitations / manual non-production checks

1. Preview remains the **original** (unstamped) file by design.  
2. Without an active document access code, Print/Download are blocked until staff issue/regenerate the code (expected).  
3. After deploy: confirm Laboratory vs Radiology labels; two results show distinct codes; 409 path shows the actionable toast; unauthorized users cannot open print-ready.

---

## Confirmation

**No production deployment, live database access, patient-file modification, commit, or push occurred.**
