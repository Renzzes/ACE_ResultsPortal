# Angled rectangular doctor portraits

**Date:** 2026-12-24
**Status:** Implemented in source; no migration, no config, no restart beyond the portal build
**Depends on:** `docs/29-PORTAL-OUR-DOCTORS.md` (photo storage, migration 034), `docs/30-PORTAL-PROMOTIONS-FAQS.md`
**Scope:** `artifacts/ace-results-portal/src/components/portal/doctor-portrait.tsx` (new),
`artifacts/ace-results-portal/src/{pages/portal/dashboard.tsx,pages/admin/our-doctors.tsx,lib/doctor-photo.ts}`,
`artifacts/api-server/src/routes/admin.ts`,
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
| Lifted edge | the path, offset `translate(6 7)`, filled `#0FBE2C`, drawn **first** | the bottom-right crescent, since only the offset peeks out |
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

### The first render was wrong, and why

The initial version looked broken next to the mock in three specific ways. Each one is a geometry mistake,
not a styling preference:

1. **The lifted edge read as a drop shadow.** `translate(1 6)` moves the copy almost straight down, so the
   sliver that peeks out is a uniform band along the entire bottom edge — including the bottom-left, where
   the artwork has nothing. The offset has to lean right as well as down: `translate(6 7)` exposes roughly
   the same thickness along the bottom *and* up the slanted right edge, and the two mitre at the
   bottom-right corner, which is the crescent in the mock.
2. **The plus badge was cut in half.** At `plusOutlinePath(196, 52, 20, 7)` the badge spans x 176–216, and
   the frame's top-right curve is right there, so the clip sliced it and the white outline merged with the
   border. `plusOutlinePath(186, 50, 19, 5.5)` keeps it ~15 px clear of the curve, which is also where the
   mock puts it.
3. **The photo was beheaded.** `xMidYMin slice` on a portrait-orientation headshot scales to cover the
   240 × 160 box, which for a 3:4 source means showing only the top half of the picture — forehead to nose,
   chin cropped. See Step 2; the fix is two placements, not one.

The white plus badge is a 12-segment outline, not a filled cross — the artwork keeps it light so it reads
over both a photo and the gradient.

Each instance mints its own gradient and clip ids from `useId()`, stripped of the colons React 18 puts in
them, because ids are referenced by `url(#…)` and a row of four doctors would otherwise collide on the
first definition.

## Step 2 — photo vs empty state

The mock shows the gradient *around* each doctor. That only happens when the picture is a cut-out with no
background; an ordinary headshot has a background of its own and must fill the frame or it looks like a
rectangle pasted into a curved border. So there are two placements, chosen from the stored data URL:

- **`data:image/png…` — a cut-out:** `preserveAspectRatio="xMidYMax meet"`. The whole subject fits inside
  the frame, standing on its bottom edge, and the gradient fills the sides and the space above the head.
  This is the mock.
- **Anything else — an ordinary photo:** `preserveAspectRatio="xMidYMin slice"`. Fills the frame, anchored
  at the top so the crop takes the chest rather than the face.

Nothing decides this by file extension guesswork at render time — the **upload** decides it honestly.
`fileToImageDataUrl()` in `src/lib/doctor-photo.ts` draws the source onto the canvas without a matte and
then reads the pixels back: `hasTransparentPixels()` samples the alpha channel, and only a source that
actually has non-opaque pixels is encoded `image/png`. An opaque PNG is re-encoded JPEG, so a plain photo
never ends up in the `meet` branch showing a hard rectangle. A tainted canvas falls back to JPEG rather
than failing the upload.

Because a 512 px cut-out PNG is far bigger than the same face as a JPEG, `MAX_OUR_DOCTOR_PHOTO_LEN` in
`artifacts/api-server/src/routes/admin.ts` went from **700 000 to 1 500 000**. The column is
`NVARCHAR(MAX)` (migration 034), so no schema change. The admin page now says so: *"A PNG with the
background removed shows the green portrait frame behind them on the patient portal; any other picture
fills the frame."*

- **No photo at all:** `PortraitSilhouette` — filled head ellipse, outlined shoulders, collar V, and a
  stethoscope arc with its bell, all in `#0FBE2C`. The frame, badge and outline are identical, so a card
  without a picture still reads as a doctor, not as a broken image.

`DoctorPortrait` takes only `fullName` (used as the SVG `aria-label`, so a photo of a doctor is announced
as that doctor) and `photoDataUrl`. The card's `alt`-equivalent role is `role="img"`.

**To make the three existing doctors look exactly like the mock, re-upload their photos as
background-removed PNGs in Admin → Our Doctors.** Nothing else needs changing; the frame, edge and badge
are already the artwork's.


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
- **Alpha is detected at upload, not assumed from the extension.** The mock's gradient shows around each
  doctor because those are background-removed PNGs. Rather than force every admin to export a PNG, the
  browser reads the drawn canvas back: transparent source stays PNG and renders contained, opaque source
  becomes JPEG and fills the frame. One file, two correct layouts.
- **The photo placement follows from that, instead of one rule for everything.** `meet` on an opaque photo
  would paste a rectangle inside a curved border; `slice` on a cut-out would crop the doctor's shoulders
  and hide the gradient that is the whole point of the frame.

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-contract                     # 7/7
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password   # 12/12
pnpm.cmd --dir scripts run test-portal-promotions-faqs       # 12/12
pnpm.cmd --dir scripts run test-portal-appointments-page     # 11/11
pnpm.cmd --dir scripts run test-patient-notifications         # 14/14
pnpm.cmd --dir scripts run test-doctor-notes-comments-expiry  # 19/19
pnpm.cmd --dir scripts run test-portal-switches-and-location  # 13/13
pnpm.cmd --dir artifacts/ace-results-portal run build
```

`test-our-doctors-and-portal-password` asserts the exact path string, the four colour constants, the
clip/stroke/offset layers, `translate(6 7)`, the badge geometry `plusOutlinePath(186, 50, 19, 5.5)`, both
`preserveAspectRatio` branches, per-instance `useId()` sanitising, and that `PortalDoctorCard` — not some
second copy — is the only place the portrait is rendered. It also asserts `doctorInitials` no longer
appears in the card body.

A second test covers the upload side: `hasTransparentPixels()` reads the alpha channel, no matte is painted
before it, only a transparent source is encoded `image/png`, a tainted canvas falls back instead of
throwing, the server ceiling is `1_500_000`, and the admin page states the PNG rule.

`test-portal-promotions-faqs` asserts `FAQ_PREVIEW_COUNT = 3`, the `slice`, the non-scrolling `<ul>`, and
that no `<ul>` in the dashboard carries `overflow-y-auto` or `max-h-[84px]`.

Manual pass:

1. Patient dashboard → Our Doctors: a doctor **with** a photo shows it, head intact, inside the leaning
   frame with the green border, the bright crescent along the **bottom-right** (not under the whole card),
   and the white plus fully inside the top-right curve, clear of the head.
2. A doctor **without** a photo shows the silhouette on the gradient, in the same frame.
3. Admin → Our Doctors → upload a **background-removed PNG**: the patient card shows the gradient around
   the doctor, matching the mock. Upload a **JPG**: it fills the frame, no rectangle inset.
4. **View All** shows the same cards; the four visible cards and the dialog's grid stay level.
5. Read Description still opens with its circular avatar and initials.
6. FAQs card: exactly three questions, no scrollbar, and its bottom edge still lines up with Our Doctors
   whether the admin has 3 FAQs or 30. **View All** opens the full list.

---

## Deploy

Commit in `work/ae-candidate`, then **Resolve → Build (isolated) → Deploy to production** in the Manager.
No migration and no scheduler restart, but the API server changes too (`MAX_OUR_DOCTOR_PHOTO_LEN`), so
deploy rather than shipping the SPA bundle alone.
