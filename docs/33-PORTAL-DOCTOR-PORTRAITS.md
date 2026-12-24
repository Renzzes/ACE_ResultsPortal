# Angled rectangular doctor portraits

**Date:** 2026-12-24
**Status:** Implemented in source; no migration, no config, no restart beyond the portal build
**Depends on:** `docs/29-PORTAL-OUR-DOCTORS.md` (photo storage, migration 034), `docs/30-PORTAL-PROMOTIONS-FAQS.md`
**Scope:** `artifacts/ace-results-portal/src/components/portal/doctor-portrait.tsx` (new),
`artifacts/ace-results-portal/src/pages/portal/dashboard.tsx`,
`scripts/src/test-our-doctors-and-portal-password.ts`, `scripts/src/test-portal-promotions-faqs.ts`

---

## Goal

Replace the circular avatar on the patient-portal doctor cards with the angled rectangular frame from the
approved artwork — the same frame for a photo and for the empty state — and cap the dashboard FAQ preview
at three questions with no scrollbar.

---

## Step 1 — one component, drawn from the artwork's own path

`components/portal/doctor-portrait.tsx` renders the sheet's `<path>` verbatim inside a `240 × 160` box:

```
M56 20H198C216 20 228 34 224 52L200 130C196 144 182 152 166 152H28C10 152 -2 138 2 120L26 42C30 28 44 20 56 20Z
```

That path does four jobs in one `viewBox`, which is why the shape matches the artwork instead of
approximating it:

| Layer | Uses | What it paints |
| --- | --- | --- |
| Lifted edge | the path, offset `translate(1 6)`, filled `#0FBE2C`, drawn **first** | the bottom-right crescent, since only the offset peeks out |
| Frame fill | the path as `clipPath`, filled with a `#E6F8EE → #A8E7C4` linear gradient | the green backdrop behind the doctor |
| Content | clipped to the path | the `<image>`, or `PortraitSilhouette` when there is no photo |
| Outline | the path, stroked `#16A34A` at `strokeWidth="5"`, `fill="none"` | the border |

Three things that look obvious and are not:

- **Not a CSS `skewY`.** A skew leans the box but distorts the corner radii along the way, so the corners
  stop matching the artwork. Using the path itself keeps them exact.
- **Not `mask-image`.** A mask clips what it covers but paints nothing, so it cannot draw the green border
  or the gradient. The `clipPath` + stroked copy pair does both from the same geometry.
- **Not `preserveAspectRatio="none"`.** That stretches the path to fill whatever the card gives it, which
  re-renders the radii as ellipses. The wrapper is `aspect-[3/2]` instead, so the box is always close to
  the 240 × 152 the path was drawn in.

The white plus badge at the top-right is a 12-segment outline (`plusOutlinePath(196, 52, 20, 7)`), not a
filled cross — the artwork keeps it light so it reads over both a photo and the gradient.

Each instance mints its own gradient and clip ids from `useId()`, stripped of the colons React 18 puts in
them, because ids are referenced by `url(#…)` and a row of four doctors would otherwise collide on the
first definition.

## Step 2 — photo vs empty state

- **Photo:** `<image href=… width="240" height="160" preserveAspectRatio="xMidYMin slice">`. `YMin` is the
  point: a headshot cropped into a landscape frame must keep the head, not the chest. `slice` fills the
  frame so the gradient never bands at the edges.
- **No photo:** `PortraitSilhouette` — filled head ellipse, outlined shoulders, collar V, and a stethoscope
  arc with its bell, all in `#0FBE2C` so the figure sits on the gradient the way the edge does. The frame,
  badge and outline are identical, so a card without a picture still reads as a doctor, not as a broken
  image.

`DoctorPortrait` takes only `fullName` (used as the SVG `aria-label`, so a photo of a doctor is announced
as that doctor) and `photoDataUrl`. The card's `alt`-equivalent role is `role="img"`.

## Step 3 — one call site

`PortalDoctorCard` in `pages/portal/dashboard.tsx` now renders
`<DoctorPortrait fullName={doctor.fullName} photoDataUrl={doctor.photoDataUrl} />` in place of the
96 px circle, and the card is `flex flex-col items-center px-4 py-6 text-center` — the frame is the full
card width instead of a centred disc.

Both surfaces that show doctors go through that one component: the **Our Doctors** carousel on the
dashboard and the **View All** dialog. `DoctorDescriptionDialog` deliberately keeps its small circular
avatar — it is a dialog header at 80 px, not a portrait card, and `doctorInitials` is still there for it.

## Step 4 — FAQs: three rows, no scroll

See `docs/32-PORTAL-APPOINTMENT-CANCEL-AND-REALTIME.md`, Step 3, for the count-cap reasoning:
`FAQ_PREVIEW_COUNT = 3`, `portalFaqs.slice(0, FAQ_PREVIEW_COUNT)`, plain bordered `<ul>`, the
`ace-scroll max-h-[84px] overflow-y-auto` wrapper removed because **View All** already reaches every
question.

---

## Decisions

- **Draw the artwork's path instead of recreating the shape in Tailwind.** The requirement was to match the
  sheet exactly. Anything built from a rotated div, a clip-path polygon, or a skewed border-radius box
  either loses the corner radii or cannot carry both the fill and the stroke.
- **Inline SVG, not a static asset.** The frame has to be the same element that clips the photo, and the
  gradient and clip ids must be unique per card.
- **The silhouette, not an empty gradient.** The 4th sample in the sheet shows a doctor figure; a blank
  frame looks like a failed upload.
- **Fixed count over fixed height.** Both stop the column resizing. A count also removes the scrollbar the
  user objected to, and keeps all three rows at their natural height instead of clipping the third.
- **Photos stay JPEG at 512 px.** The mock's gradient visible *around* each doctor comes from
  background-removed PNGs. `fileToPhotoDataUrl()` encodes JPEG, so an uploaded photo fills the frame and
  only the empty state shows the gradient. Keeping PNG alpha would mean raising
  `MAX_OUR_DOCTOR_PHOTO_LEN` (currently 700 000) for no change to the frame itself, so it was left alone.

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-contract                     # 7/7
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password   # 11/11
pnpm.cmd --dir scripts run test-portal-promotions-faqs       # 12/12
pnpm.cmd --dir scripts run test-portal-appointments-page     # 11/11
pnpm.cmd --dir scripts run test-patient-notifications         # 14/14
pnpm.cmd --dir scripts run test-doctor-notes-comments-expiry  # 19/19
pnpm.cmd --dir scripts run test-portal-switches-and-location  # 13/13
pnpm.cmd --dir artifacts/ace-results-portal run build
```

`test-our-doctors-and-portal-password` asserts the exact path string, the four colour constants, the
clip/stroke/offset layers, `xMidYMin slice`, the silhouette branch, per-instance `useId()` sanitising, and
that `PortalDoctorCard` — not some second copy — is the only place the portrait is rendered. It also
asserts `doctorInitials` no longer appears in the card body.

`test-portal-promotions-faqs` asserts `FAQ_PREVIEW_COUNT = 3`, the `slice`, the non-scrolling `<ul>`, and
that no `<ul>` in the dashboard carries `overflow-y-auto` or `max-h-[84px]`.

Manual pass:

1. Patient dashboard → Our Doctors: a doctor **with** a photo shows it, head intact, inside the leaning
   frame with the green border, the bright edge along the bottom-right, and the white plus at top-right.
2. A doctor **without** a photo shows the silhouette on the gradient, in the same frame.
3. **View All** shows the same cards; the four visible cards and the dialog's grid stay level.
4. Read Description still opens with its circular avatar and initials.
5. FAQs card: exactly three questions, no scrollbar, and its bottom edge still lines up with Our Doctors
   whether the admin has 3 FAQs or 30. **View All** opens the full list.

---

## Deploy

Commit in `work/ae-candidate`, then **Resolve → Build (isolated) → Deploy to production** in the Manager.
Front-end only: no migration, no API change, no scheduler restart.
