# Patient Portal — About Our Hospital, Branding Assets, Collapsible Forgot Access Code

**Date:** 2026-12-23
**Status:** Implemented in source; **not deployed to production**
**Scope:** Patient sidebar, patient dashboard, unlock dialog, new `/portal/about` page

---

## Goal

Four UI changes, all patient-side only. No API, no SQL, no schema change.

1. **Forgot Access Code is collapsed.** The "Request another access code" panel only appears after
   the patient clicks *Forgot Access Code?* — including when the code has expired.
2. **Your Diagnostic Results | Available Documents.** A vertical rule sits between the hero title
   and the documents heading, and the leaf/document artwork moved behind the *View All* pill and got
   bigger.
3. **About Our Hospital.** New portal page (Vision, Mission, Core Values, hospital copy) linked from
   the sidebar.
4. **Branding.** `PatientDashboard_BG.png` behind the dashboard welcome band, `NavbarFoot.png` in the
   sidebar footer, `ACE-MED-CEBU-LOGO.png` as the sidebar mark.

---

## What changed

| File | Change |
| --- | --- |
| `artifacts/ace-results-portal/public/ACE-MED-CEBU-LOGO.png` | New asset (emblem, RGBA, 1426×1103). |
| `artifacts/ace-results-portal/public/NavbarFoot.png` | New asset (A+ and tagline artwork, 1182×1330). |
| `artifacts/ace-results-portal/public/PatientDashboard_BG.png` | New asset (hospital facade band, 2172×724). |
| `artifacts/ace-results-portal/src/components/portal/results-unlock-dialog.tsx` | Deleted the `codeExpired → setForgotOpen(true)` effect; the button reports `aria-expanded` and points at `#forgot-access-code`; expired copy says "Select Forgot Access Code below". |
| `artifacts/ace-results-portal/src/components/layout/patient-layout.tsx` | `About Our Hospital` nav item (`Info` icon) after Messages; white `logo_ace.png` card replaced by the emblem + "ACE / Medical Center - Cebu" text; footer text block replaced by `NavbarFoot.png` with a top fade mask; `LeafWatermark` removed. |
| `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx` | Welcome band over `PatientDashboard_BG.png` with the identity card overlapping its base; vertical rule between hero and documents; leaf artwork re-anchored `right-3 top-5 h-[13rem] sm:h-[15rem]`. |
| `artifacts/ace-results-portal/src/pages/portal/about.tsx` | New page: hero band, About copy, Mission, Vision, four Core Values, tagline footer. |
| `artifacts/ace-results-portal/src/App.tsx` | `/portal/about` route. |
| `scripts/src/test-portal-about-and-branding.ts` | New suite, 5 tests. |
| `scripts/package.json` | `test-portal-about-and-branding` script. |

---

## Decisions

**The assets came from the reference tree, the code did not.** The three PNGs only existed in
`E:\ace-results-portal-source\public` (the forbidden build source). They were copied into
`work/ae-candidate` because they are binary brand artwork with no logic; every `.tsx` change was
written against the candidate tree.

**About is static content in the page, not a database table.** The hospital copy changes a few times
a year and there is no admin screen for it, so it is plain JSX. `building.jpg` and
`PatientDashboard_BG.png` are reused rather than adding more assets.

**No "Goal" section.** The brief listed "Vision, Mission, Goal and Core values" but supplied no goal
text, so the page shows only the four blocks that have copy — inventing hospital strategy wording is
worse than omitting a heading.

**The sidebar wordmark is text, not an image.** `ACE-MED-CEBU-LOGO.png` is the emblem only (no
lettering), so "ACE" and "Medical Center - Cebu" are rendered as white text next to it to match the
sample. `logo_ace.png` stays in `public/` because the sign-in layout still uses it.

**The footer artwork is masked, not tinted.** `NavbarFoot.png` is opaque dark green, so drawing it
flat would show a rectangle against the `#063D2B` rail. A `linear-gradient` mask fades its top edge
into the sidebar; the same technique `BuildingBackdrop` already uses.

**The expired code no longer opens the request panel.** Expanding it automatically was the reason the
panel was always in the patient's way. The expired alert now tells the patient to select Forgot Access
Code, and the panel is still the only path to a new code.

---

## Verification

- `pnpm run typecheck` and `pnpm run build` clean.
- `pnpm --dir scripts run test-portal-about-and-branding` — 5/5.
- `test-portal-sidebar-branding` (BuildingBackdrop still present in all three rails),
  `test-our-doctors-and-portal-password`, `test-portal-switches-and-location`,
  `test-result-document-access-codes`, `test-identity-capture`, `test-doctor-notes-comments-expiry`,
  `test-patient-dashboard-refinement` — 75/76.
- The single failure is `test-access-code-request-and-contact` → "service worker leaves API/document
  requests to the network". It asserts a `fetch` handler that `public/sw.js` deliberately dropped
  (its own comment: "It caches nothing, so it must not intercept fetches"). Both files are untouched
  by this change and the failure reproduces at HEAD.
- The rendered pages were **not** screenshotted: `/portal/*` needs a patient session, so the layout
  is verified by source review and the build only.

---

## Notes

The three new PNGs add ~4.2 MB to `dist/public` (the largest is `PatientDashboard_BG.png` at 1.7 MB).
They are served as-is, so first paint of the dashboard pulls them. If that matters, re-encode the two
opaque photos to JPEG and downscale the emblem to the rendered size; nothing in the source references
their dimensions.
