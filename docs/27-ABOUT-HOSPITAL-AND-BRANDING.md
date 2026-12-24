# Patient Portal — About Our Hospital, Branding Assets, Collapsible Forgot Access Code

**Date:** 2026-12-23
**Status:** Implemented in source; **not deployed to production**
**Scope:** Patient sidebar, patient dashboard, unlock dialog, `/portal/about` page, notification bell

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
| `artifacts/ace-results-portal/public/aboutfooter.png` | New asset (About page footer band, RGBA, 1321×95). **Replaced by `FooterImage.png` on 2026-12-24 — see `docs/28-DOCTOR-DESCRIPTION-AND-ADMIN-GRID.md`.** |
| `artifacts/ace-results-portal/src/components/portal/results-unlock-dialog.tsx` | Deleted the `codeExpired → setForgotOpen(true)` effect; the button reports `aria-expanded` and points at `#forgot-access-code`; expired copy says "Select Forgot Access Code below". |
| `artifacts/ace-results-portal/src/components/layout/patient-layout.tsx` | `About Our Hospital` nav item (`Info` icon) after Messages; white `logo_ace.png` card replaced by the emblem + "ACE / Medical Center - Cebu" text; footer text block replaced by `NavbarFoot.png` with a top fade mask; `LeafWatermark` and the patient rail's `BuildingBackdrop` removed; new `chromeless` mode that drops the white top bar and floats the hamburger, bell and avatar over the page banner; the account controls moved into one `accountControls(onBanner)` helper reused by both bars. |
| `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx` | Renders `chromeless`. Welcome band over `PatientDashboard_BG.png` with the identity card overlapping its base and a `linear-gradient` mask fading the band's lower 42 % away; vertical rule between hero and documents; leaf artwork re-anchored `right-3 top-5 h-[13rem] sm:h-[15rem]`. |
| `artifacts/ace-results-portal/src/pages/portal/about.tsx` | New page: full-bleed facade band, one white container holding About + Mission + Vision + Core Values, `aboutfooter.png` band. |
| `artifacts/ace-results-portal/src/components/portal/patient-notifications-bell.tsx` | New popover bell for the patient rail, mirroring the staff/doctor/admin one. |
| `artifacts/ace-results-portal/src/App.tsx` | `/portal/about` route. |
| `scripts/src/test-portal-about-and-branding.ts` | New suite, 10 tests. |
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

## Second follow-up review (same day)

Three more screenshots, four more problems, all fixed:

1. **The rail artwork was cropped on short screens.** `h-[13rem] object-cover` sliced the A+ emblem
   off `NavbarFoot.png` in the mobile drawer. It is now `h-auto max-h-[45vh] w-full object-contain`,
   so the artwork keeps its natural 1182×1330 aspect and the whole thing is always visible; the top
   mask was shortened to 24 % so the emblem is not faded away with the edge.
2. **No separators between the nav groups.** `NAV` entries carry a `group` number and `NavLinks`
   draws a `mx-5 h-px bg-white/15` rule whenever the group changes, plus one above Sign out —
   Dashboard…Messages | About Our Hospital, Help & Support | Sign out, as in the sample.
3. **Our Doctors ended short of the right column.** The workspace grid is `items-stretch` and the
   section is `flex min-h-0 flex-1 flex-col`, so it absorbs the leftover height and its base lines up
   with the bottom of the Appointments/Messages/Need Help column.
4. **About did not match the sample.** Rewritten: `chromeless` so the facade band bleeds to the top
   edge, one white rounded container holding the About row (photo left, heading + red rule + three
   paragraphs right), Mission and Vision as icon | rule | text tiles, "Our Core Values" between two
   hairlines with four icon-and-label tiles, and `aboutfooter.png` as the full-bleed closing band.

---

## Third follow-up review (same day)

- The About footer band sat inside `<main>`'s horizontal padding, so a strip of page background
  showed on both ends. It now carries `-mx-3 sm:-mx-6` with a matching
  `w-[calc(100%+1.5rem)] sm:w-[calc(100%+3rem)]`, which is how the hero band already bleeds, and
  `-mt-2` tucks its transparent top corner under the container so the diagonal rises out of the card.
- The dashboard greeting was replaced with the requested hero copy — eyebrow pill, "Your Health,
  Our Commitment" with the second line in a `bg-clip-text` gradient, a red→green accent rule and
  "Quality Care. Accessible Records. For Everyone." — instead of three plain paragraphs.

---

## Fourth follow-up review (same day)

- The eyebrow pill was dropped from the dashboard hero (the hospital name already lives in the rail)
  and the type was pulled back to `1.5rem → 1.85rem` for the heading and `12.5px → 13.5px` for the
  subtitle. The gradient headline, accent rule and emphasised subtitle stay.
- **The patient bell no longer navigates.** It was a `<Link href="/portal/notifications">`, so opening
  it replaced the page. `PatientNotificationsBell` is now a Radix `Popover` — newest 15 notifications
  in a `max-h-[22rem] overflow-y-auto` list, "Mark all read", and "View all notifications" for the
  page — matching `PortalNotificationsBell`, which the staff, doctor and admin rails already used.
  No API change: `/api/portal/notifications` already sorts `created_at DESC`, and the list query is
  `enabled: token && open` so it only fetches when the panel is opened.

---

## Fifth follow-up review (2026-12-24)

`aboutfooter.png` is gone: the About page now closes with `FooterImage.png`, bled to the same
left/right inset as the header facade image so the two bands line up. Details in
`docs/28-DOCTOR-DESCRIPTION-AND-ADMIN-GRID.md`.

---

## Decisions

**The assets came from the reference tree, the code did not.** The four PNGs only existed in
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

**The footer artwork is shown whole and masked, not cropped to a strip.** `NavbarFoot.png` is opaque
dark green, so drawing it flat would show a rectangle against the `#063D2B` rail. It renders at the
rail's full width with its natural aspect (`h-auto`, capped at `45vh`) and a `linear-gradient` mask
that fades its top 24 %, so the artwork melts into the rail, the tagline stays crisp, and the A+
emblem is never sliced off on a short viewport — the same fade technique `BuildingBackdrop` uses.
Because the artwork already contains the facade, the patient rail no longer renders
`BuildingBackdrop`; the staff and doctor rails still do.

**Only the dashboard and About are chromeless.** `PatientLayout` gained a `chromeless` prop that
removes the white bar (title, search box) and floats the hamburger, bell and avatar in a translucent
pill at the top-right of `<main>`. The controls live in one `accountControls(onBanner)` helper so both
bars reuse the same notification link and account menu, and the overlay is an absolutely positioned
child of the scrolling `<main>`, so it scrolls away with the banner instead of hovering over the
cards. Both pages own a full-bleed facade band that starts at the top edge, which a white header above
it would break. Every other portal page keeps the white header, and with it the search box.

**The expired code no longer opens the request panel.** Expanding it automatically was the reason the
panel was always in the patient's way. The expired alert now tells the patient to select Forgot Access
Code, and the panel is still the only path to a new code.

---

## Verification

- `pnpm run typecheck` and `pnpm run build` clean; `dist/public/FooterImage.png` present.
- `pnpm --dir scripts run test-portal-about-and-branding` — 10/10.
- `pnpm --dir scripts run test-portal-sidebar-branding` — 7/7.
- The nine portal UI source-contract suites — `test-portal-sidebar-branding`,
  `test-portal-switches-and-location`, `test-identity-capture`, `test-doctor-notes-comments-expiry`,
  `test-our-doctors-and-portal-password`, `test-portal-about-and-branding`,
  `test-announcement-login-prompt`, `test-patient-notifications`, `test-portal-document-access-fix` —
  95/95.
- `test-result-document-access-codes` — 12/12, run with a throwaway `JWT_SECRET`; it reads no env file
  and no database.
- Pre-existing failure, not caused by this change: `test-access-code-request-and-contact` →
  "service worker leaves API/document requests to the network". It asserts a `fetch` handler that
  `public/sw.js` deliberately dropped (its own comment: "It caches nothing, so it must not intercept
  fetches"). Both files are untouched here and the failure reproduces at HEAD.
- Also pre-existing: eight `scripts/package.json` entries point at files that are not in the repo
  (`test-patient-dashboard-refinement`, `test-spa-fallback`, `test-document-access-e2e`,
  `test-apply-production-env-his`, `test-cross-portal-data-fixes`, `test-cross-portal-security-hardening`,
  `test-cross-portal-http-integration`, `test-browser-workflow-verification`). They fail with
  "Could not find" and are unrelated to this change; an earlier note in this document counted
  `test-patient-dashboard-refinement` as passing, which it cannot.
- The rendered pages were **not** screenshotted: `/portal/*` needs a patient session, so the layout
  is verified by source review and the build only.

---

## Notes

The four branding PNGs add 4.62 MB to `dist/public` (the largest is `PatientDashboard_BG.png` at
1.72 MB; `FooterImage.png` replaced the 109 KB `aboutfooter.png` with a 424 KB trimmed band).
They are served as-is, so first paint of the dashboard pulls them. If that matters, re-encode the two
opaque photos to JPEG and downscale the emblem to the rendered size; nothing in the source references
their dimensions.
