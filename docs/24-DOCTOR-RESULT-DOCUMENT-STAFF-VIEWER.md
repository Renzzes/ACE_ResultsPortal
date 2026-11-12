# Doctor Portal Patient Results — Staff Result Document Viewer

**Date:** 2026-11-12
**Status:** Implemented in source; **not deployed to production**
**Scope:** Doctor Portal → Patient Results → **Result Document** only

---

## Goal

Give physicians the viewer the Staff Desk already has — the app-drawn PDF with the page strip,
page box, zoom steps and "Viewer only · use Print or Download" — and the same Print/Download
behind it. Nothing else on Patient Results, and nothing on the Patient Profile viewer, changes.

---

## Why the old path was wrong, not just ugly

The doctor pane embedded the file in an `<iframe>` and printed with
`iframe.contentWindow.print()`. A browser-plugin embed carries its own Print button, and
**nothing clicked inside it reaches the API** — so a physician printing or downloading a result
produced no audit row and no branded header, and the app's own Print button printed the
**unstamped original**. Staff Desk had already been moved off that path for the same reason.

---

## What changed

| File | Change |
| --- | --- |
| `src/components/doctor/document-preview.tsx` | `DocumentPreviewPane` gains a `stamped = variant === "results"` switch, a `useStaffDocumentPreview` hook, print-ready `handlePrint`/`handleDownload` branches, a new `StampedResultFrame`, and `physicianPrintReadyMessage`. |
| `scripts/src/test-physician-result-document-viewer.ts` | New suite, 6 tests. |
| `scripts/package.json` | Registered `test-physician-result-document-viewer`. |

No API change and no schema change.

---

## Decisions

**The physician was already allowed on the stamped route.** `GET /api/results/:id/print-ready`
is `requireAuth` + `canAccessResult`, with no staff-only `requireRole`. `canAccessResult` has a
real physician branch (active physician, not archived, assigned via result assignment or the
patient's care team), and the route already skips the Get Result handover for
`role !== "physician"`. So the route was built expecting physicians; only the UI never called it.
Reusing it means the doctor's Print/Download gets the identical ACE header, the result's real
access code on every page, the `Generated`/`Printed`/`Downloaded` stamp and the same audit action.

**Reuse the staff leaf modules, not the staff page.** The doctor pane imports
`StaffPdfViewer` and the `print-ready` helpers directly. Both are role-neutral leaves — the
viewer only draws canvases, and `fetchPrintReadyBlob` only needs a result id and the bearer token
in `ace_access_token`, which is where every employee session (staff, physician, admin) stores it.
Importing `staff/document-preview.tsx` instead would have dragged the staff assignment control and
the archive/release/delete buttons into the doctor chunk for two small helpers.

**Copy differs where the roles differ.** A physician cannot issue a document access code, so the
409 notice and toast say *ask Medical Records* rather than naming the Staff Desk
"Regenerate Document Access Code" button. This is the only wording that is not shared.

**The switch is per-variant, not per-page.** `variant="profile"` (Patient Profile) and the default
variant keep `LiveDocumentFrame` and the old iframe print path untouched, because the request was
explicitly limited to Result Document. Both the desktop pane and the mobile bottom sheet pass
`variant="results"`, so neither can be left on the old embed — the test asserts both.

---

## Verification

- `pnpm -C scripts run test-physician-result-document-viewer` → 6/6.
- Regression: `test-get-result-appointments` 25/25, `test-staff-desk-document-header` 15/15,
  `test-print-layout-and-physician-access` 10/10, `test-doctor-payments` 26/26,
  `test-portal-sidebar-branding` 6/6.
- `typecheck` (scripts + portal) clean; portal build `✓ 11.35s`.
- Not browser-verified. A physician must confirm on the deployed preview that a released result
  opens in the canvas viewer with the access-code header visible, and that Print opens a stamped
  PDF in a new tab.
