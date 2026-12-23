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
| `artifacts/ace-results-portal/src/components/layout/patient-layout.tsx` | `About Our Hospital` nav item (`Info` icon) after Messages; white `logo_ace.png` card replaced by the emblem + "ACE / Medical Center - Cebu" text; footer text block replaced by `NavbarFoot.png` with a top fade mask; `LeafWatermark` and the patient rail's `BuildingBackdrop` removed; new `chromeless` mode that drops the white top bar and floats the hamburger, bell and avatar over the page banner; the account controls moved into one `accountControls(onBanner)` helper reused by both bars. |
| `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx` | Renders `chromeless`. Welcome band over `PatientDashboard_BG.png` with the identity card overlapping its base and a `linear-gradient` mask fading the band's lower 42 % away; vertical rule between hero and documents; leaf artwork re-anchored `right-3 top-5 h-[13rem] sm:h-[15rem]`. |
| `artifacts/ace-results-portal/src/pages/portal/about.tsx` | New page: hero band, About copy, Mission, Vision, four Core Values, tagline footer. |
| `artifacts/ace-results-portal/src/App.tsx` | `/portal/about` route. |
| `scripts/src/test-portal-about-and-branding.ts` | New suite, 6 tests. |
| `scripts/package.json` | `test-portal-about-and-branding` script. |
| `scripts/src/test-portal-sidebar-branding.ts` | Building-backdrop checks now cover the staff and doctor rails only; the patient rail is asserted to use `NavbarFoot.png` with no facade behind it. |

---

## Follow-up review (same day)

Screenshots of the first pass showed four problems, all fixed: the facade image bled through the
masked top of the footer artwork, the dashboard band ended on a hard edge, the white top bar still
carried a "DASHBOARD" title and search box, and the vertical rule was shorter than the card. The
patient rail therefore dropped `BuildingBackdrop` entirely, the footer artwork became
`object-cover object-bottom` at full rail width, the band gained a bottom fade mask, the dashboard
switched to `chromeless`, and the rule became `self-stretch`.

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

**The footer artwork is masked and full-width, not a centred thumbnail.** `NavbarFoot.png` is opaque
dark green, so drawing it flat would show a rectangle against the `#063D2B` rail. It is now
`h-[13rem] w-full object-cover object-bottom` with a `linear-gradient` mask that fades its top 42 %,
so the artwork melts into the rail and the tagline stays crisp — the same technique
`BuildingBackdrop` uses. Because the artwork already contains the facade, the patient rail no longer
renders `BuildingBackdrop`; the staff and doctor rails still do.

**Only the dashboard is chromeless.** `PatientLayout` gained a `chromeless` prop that removes the
white bar (title, search box) and floats the hamburger, bell and avatar in a translucent pill at the
top-right of `<main>`. The controls live in one `accountControls(onBanner)` helper so both bars reuse
the same notification link and account menu, and the overlay is an absolutely positioned child of the
scrolling `<main>`, so it scrolls away with the banner instead of hovering over the cards. Every
other portal page keeps the white header, and with it the search box.

**The expired code no longer opens the request panel.** Expanding it automatically was the reason the
panel was always in the patient's way. The expired alert now tells the patient to select Forgot Access
Code, and the panel is still the only path to a new code.

---

## Verification

- `pnpm run typecheck` and `pnpm run build` clean.
- `pnpm --dir scripts run test-portal-about-and-branding` — 6/6.
- `pnpm --dir scripts run test-portal-sidebar-branding` — 7/7.
- Combined portal UI suites — `test-portal-sidebar-branding`, `test-portal-switches-and-location`,
  `test-identity-capture`, `test-doctor-notes-comments-expiry`, `test-patient-dashboard-refinement`,
  `test-our-doctors-and-portal-password`, `test-portal-about-and-branding`,
  `test-announcement-login-prompt`, `test-patient-notifications`, `test-portal-document-access-fix` —
  88/88.
- `test-result-document-access-codes` — 12/12, run with a throwaway `JWT_SECRET`; it reads no env file
  and no database.
- Pre-existing failure, not caused by this change: `test-access-code-request-and-contact` →
  "service worker leaves API/document requests to the network". It asserts a `fetch` handler that
  `public/sw.js` deliberately dropped (its own comment: "It caches nothing, so it must not intercept
  fetches"). Both files are untouched here and the failure reproduces at HEAD.
- The rendered pages were **not** screenshotted: `/portal/*` needs a patient session, so the layout
  is verified by source review and the build only.

---

## Notes

The three new PNGs add ~4.2 MB to `dist/public` (the largest is `PatientDashboard_BG.png` at 1.7 MB).
They are served as-is, so first paint of the dashboard pulls them. If that matters, re-encode the two
opaque photos to JPEG and downscale the emblem to the rendered size; nothing in the source references
their dimensions.
