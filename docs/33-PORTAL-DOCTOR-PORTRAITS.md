# Angled SVG doctor portrait frame

**Date:** 2026-12-24
**Status:** Implemented in source; no migration, no API change, no restart beyond the portal build
**Depends on:** `docs/29-PORTAL-OUR-DOCTORS.md` (photo storage, migration 034), `docs/30-PORTAL-PROMOTIONS-FAQS.md`
**Scope:** `artifacts/ace-results-portal/src/components/portal/doctor-profile-frame.tsx` (new, replaces
`doctor-portrait.tsx`), `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx`,
`artifacts/ace-results-portal/src/pages/admin/our-doctors.tsx` (Add Doctor container only),
`scripts/src/test-our-doctors-and-portal-password.ts`, `scripts/src/test-portal-promotions-faqs.ts`

Frontend presentation only. Doctor records, the `photo_data_url` column, the upload pipeline and the admin
page are untouched — the spec is explicit that no image URL, record or table structure may change.

---

## Goal

Every doctor card in the patient portal shows the photograph inside the artwork's angled rounded-rectangle
frame — green border, gradient backing, white medical plus — instead of the ordinary circular avatar, with
the same frame (and a doctor silhouette) when a doctor has no photo. Cap the dashboard FAQ preview at three
questions with no scrollbar.

---

## Step 1 — one `<path>`, used twice

`components/portal/doctor-profile-frame.tsx` exports `DoctorProfileFrame({ photo, name, objectPosition, className })`.
The shape is a single path in a `240 × 200` viewBox, built from four corner points
`(60,14) (230,14) (190,190) (20,190)` joined by radius-30 quadratic curves, so the slant is in the geometry
rather than a transform:

```
M53.4 43.3Q60 14 90 14L200 14Q230 14 223.4 43.3L196.6 160.7Q190 190 160 190L50 190Q20 190 26.6 160.7Z
```

Its bounding box is `20,14 210×176` (ratio 1.19) and the wrapper is `aspect-[6/5]` (1.20), so the frame is
drawn at the proportions the mock was drawn at. That matters: the first version of this component used a
230 × 132 path (ratio 1.74) and the result read as a flat banner, not a portrait.

The same `d` string serves three purposes, which is what keeps the border glued to the edge of the photo:

| Layer | Uses | What it paints |
| --- | --- | --- |
| 1. Lifted edge | the path, `transform="translate(7 5)"`, filled `#0FBE2C` | the crescent that peeks out bottom-right |
| 1. Frame fill | the path, filled with a `#EAFBF1 → #A9E9C6` linear gradient | the green backdrop behind the doctor |
| 2. Photograph | the path as `clipPath`, wrapping an `<image>` | the doctor, masked to exactly the frame |
| 3. Outline | the path, stroked `#159B50` at `strokeWidth="3.5"`, `fill="none"` | the border |
| 4. Plus badge | `plusPath(199, 45, 13, 4)`, a 12-segment outline | white cross (`strokeWidth="3"`) with a 40 %-opacity `#159B50` pass under it (`strokeWidth="4.5"`) |

Three approaches the spec rules out, and the concrete reason each fails here:

- **CSS `skew`** leans the box but shears the corner radii into ellipses, so the corners stop matching the
  artwork. The path carries the slant, so the radii stay circular.
- **`clip-path: polygon(...)`** clips but cannot be stroked, so there would be no green border, and a
  polygon has hard corners.
- **A circular avatar** is what is being replaced; the empty state reuses the frame rather than getting its
  own placeholder.

The outer `<svg>` uses `preserveAspectRatio="xMidYMid meet"` (uniform scale, no distortion) and
`overflow-visible`, because the lifted edge deliberately extends past the path's box.

Each instance mints its own gradient and clip ids from `useId()` stripped of React 18's colons — ids resolve
by `url(#…)` document-wide, so a row of four doctors would otherwise all bind to the first definition.

### The badge moved twice

The first badge, `plusPath(184, 60, 20, 6)` with a 4.5-unit white stroke, spans 40 × 40 viewBox units — about
a fifth of the frame's width — so at card size it competes with the face. `plusPath(199, 45, 13, 4)` at a
3-unit stroke halves the arm and lifts it into the very top-right corner the way the artwork has it: its box
is x 186–212, y 32–58, against a top edge at y 14 and a slanted right boundary near x 223 at that height, so
it stays clear of the border and never sits over the subject's face. The translucent green underlay drops to
4.5 so the outline stays proportional.

## Step 2 — the photograph, and what it is fitted into

`<image>` gets `preserveAspectRatio="xMidYMid slice"`: scale to cover the frame, centre, crop the overflow.
Previewed against a 1024 × 1536 headshot, the taller frame shows the whole face with the shoulders bleeding
off the bottom, which is exactly how the mock reads. Top-anchoring (`xMidYMin`) cropped the chin instead.

`objectPosition` is the per-doctor escape hatch for a subject that is not centred in its own file. It
accepts the CSS keywords (`left`, `right`, `top`, `bottom`, `center`) or a percentage, on one or two axes.
`placement()` turns it into a rectangle: when either axis moves off centre, the box grows by
`POSITION_RANGE = 20` viewBox units and slides the other way by that proportion, so sliding the subject
never opens a gap of bare gradient on the opposite edge. A centred photo pays nothing for it.

Nothing here removes a background. Photos render as uploaded. The upload pipeline in
`src/lib/doctor-photo.ts` is unchanged from the previous commit and keeps PNG alpha when the source already
has it, so an admin who *chooses* to upload a cut-out still gets the gradient showing around the doctor —
`slice` on a transparent PNG simply leaves the gradient visible through the transparent pixels.

**No photo:** `DoctorSilhouette` — filled head ellipse, outlined shoulders, collar V, and a stethoscope arc
with its bell, all in `#0FBE2C` — drawn inside the identical frame, badge and outline, so an empty card reads
as a doctor rather than a failed image.

`name` becomes `aria-label` on `role="img"`, so a photo of Dr. Briones is announced as Dr. Briones.

## Step 3 — both portal surfaces, one component

`PortalDoctorCard` in `pages/portal/dashboard.tsx:1183` renders
`<DoctorProfileFrame photo={doctor.photoDataUrl} name={doctor.fullName} />`. That single card backs both
surfaces that show doctors — the **Our Doctors** carousel on the dashboard and the **View All** dialog — so
one swap covers both.

`DoctorDescriptionDialog` (`pages/portal/dashboard.tsx:1220`) previously kept an 80 px `rounded-full` circle
with initials; it now uses the same frame at `className="mx-auto w-40"`, which is the "other doctor profile
preview that currently uses circular images" in the spec. The module-level `doctorInitials()` helper is
deleted — nothing renders a circle in the portal any more.

The **admin** Our Doctors page keeps its small circular `DoctorAvatar` in the card grid. That is the staff
editing surface, not a patient-facing profile preview, and the spec says not to redesign unrelated
components.

Card layout, name, specialty pill, Read Description button, carousel, pagination and the DB integration are
unchanged; the grid cells are `h-full` with the button pinned by `mt-auto`, so a row of cards with and
without descriptions stays level.

## Step 4 — FAQs: three rows, no scroll

See `docs/32-PORTAL-APPOINTMENT-CANCEL-AND-REALTIME.md`, Step 3, for the count-cap reasoning:
`FAQ_PREVIEW_COUNT = 3`, `portalFaqs.slice(0, FAQ_PREVIEW_COUNT)`, plain bordered `<ul>`, the
`ace-scroll max-h-[84px] overflow-y-auto` wrapper removed because **View All** already reaches every
question.

---

## Step 5 — the admin Add Doctor container

`pages/admin/our-doctors.tsx` follows the supplied mock. The **Doctors List** grid below it is untouched.

- One white `AdminCard` (`overflow-hidden`, `p-0`) instead of a tinted card wrapping a nested white form box,
  so the header band reads as the top of the same card.
- A mint gradient band (`#EAF8F0 → #F2FBF6 → #D8F1E5`) with the stethoscope tile, a hairline vertical
  divider, the title in near-black `#12233F` at 20 px, and `AddDoctorBannerArt` — an inline SVG clipboard
  (white body, dark-green clip, patient glyph, bright `#0FBE2C` plus badge) tilted −8° over two soft waves.
  Inline, not an asset: it inherits nothing from the build, needs no file to ship, and stays crisp.
- A dashed dropzone with an `ImagePlus` glyph, "Profile Photo", "Upload a clear photo of the doctor.", a
  **Choose Photo** button with an upload icon, and the "JPG, PNG (Max 5 MB)" line. The long PNG-transparency
  paragraph is gone — the frame now renders any photo correctly, so the hint was noise.
- Once a file is picked, the preview is the real `DoctorProfileFrame` at `w-36`, not a circle, so what the
  admin sees is what the patient gets.
- Fields keep their arrangement (Doctor Name with Description under it in the middle column, Specialty in
  the right column, separated from the dropzone by a vertical rule), with a 6-row textarea and a
  `0 / 2000` counter. Clear and Add Doctor stay bottom-right.

---

## Decisions

- **Draw the shape from a path, not from Tailwind primitives.** The requirement is to match the reference
  exactly. A rotated div, a polygon clip, or a skewed border-radius box either loses the corner radii or
  cannot carry both the fill and the stroke.
- **One path string, three uses.** Any duplication of the geometry (a separate outline path, say) drifts as
  soon as someone nudges the shape.
- **`xMidYMid slice` over a per-format branch.** The earlier version switched between `meet` for PNGs and
  `slice` for JPEGs. With a frame this tall, centred cover is correct for an ordinary headshot and harmless
  for a cut-out, so the presentation no longer depends on an encoding detail.
- **`objectPosition` as a prop, not a database column.** The spec allows an image-positioning field only if
  one is needed; a prop keeps the change frontend, and the store can adopt it later without touching this
  component's contract.
- **The silhouette, not an empty gradient.** The reference's fourth sample shows a doctor figure; a blank
  frame looks like a broken upload.
- **Fixed FAQ count over fixed height.** Both stop the column resizing. A count also removes the scrollbar
  the user objected to and keeps all three rows at natural height.
- **The banner is inline SVG, not an uploaded illustration.** It has to sit flush against the card's rounded
  top and recolour with the palette; a raster asset would need a second file and a transparent export.
- **The pending photo previews in the patient frame.** A circle in the admin and a skewed frame in the
  portal means the admin is guessing at the crop. Same component, same `aspect-[6/5]`, at `w-36`.

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-contract                          # 7/7
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password   # 13/13
pnpm.cmd --dir scripts run test-portal-promotions-faqs            # 12/12
pnpm.cmd --dir scripts run test-portal-appointments-page          # 11/11
pnpm.cmd --dir scripts run test-patient-notifications             # 14/14
pnpm.cmd --dir scripts run test-doctor-notes-comments-expiry      # 19/19
pnpm.cmd --dir scripts run test-portal-switches-and-location      # 13/13
pnpm.cmd --dir artifacts/ace-results-portal run build
```

`test-our-doctors-and-portal-password` asserts the exact path string, the four colour constants, the five
layers appearing in paint order, `translate(7 5)`, `aspect-[6/5]`, `preserveAspectRatio="xMidYMid slice"`,
the badge geometry `plusPath(199, 45, 13, 4)` and its 3-unit white stroke, the absence of any
`polygon`/`skew` code path, the `objectPosition` handling, per-instance `useId()` sanitising, and that the
dashboard imports `DoctorProfileFrame` and contains no `DoctorPortrait`, no `doctorInitials` and exactly two
frame call sites. A separate test pins the Add Doctor container: the banner art, the white card shell,
`ImagePlus`, "Choose Photo", "JPG, PNG (Max 5 MB)", the 6-row textarea, the `w-36` frame preview, and that
the old "Upload Photo" label and transparency paragraph are gone — while the Doctors List grid assertions in
the preceding test still hold.

The geometry was checked by rasterising the component's own constants against a generated headshot
(`@napi-rs/canvas`, `Path2D` + `clip` + `drawImage`) at three anchors — centred, top-anchored, and no photo —
before wiring it in, which is how the flat 1.74-ratio path and the `translate(6 7)` shadow were rejected. The
banner art is rasterised the same way.

Manual pass:

1. Patient dashboard → Our Doctors: a doctor **with** a photo shows the whole face inside the leaning frame,
   green border, bright crescent along the **bottom-right** (not under the whole card), white plus fully
   inside the top-right curve and clear of the head.
2. A doctor **without** a photo shows the silhouette on the gradient, in the same frame at the same size.
3. **View All** shows the same cards; rows stay level whether or not a doctor has a description.
4. Read Description opens with the framed portrait above the name, and the admin's line breaks survive.
5. Resize to a narrow viewport: the frame scales with the card and never overflows it.
6. FAQs card: exactly three questions, no scrollbar, bottom edge still lining up with Our Doctors whether
   the admin has 3 FAQs or 30. **View All** opens the full list.
7. Admin → Our Doctors: the Add Doctor band shows the clipboard artwork at the right, the dropzone offers
   **Choose Photo** with the "JPG, PNG (Max 5 MB)" line, and picking a file previews it inside the patient
   frame. The Doctors List below is unchanged.

---

## Deploy

Commit in `work/ae-candidate`, then **Resolve → Build (isolated) → Deploy to production** in the Manager.
Portal-only change, so no migration and no scheduler restart is caused by this document — but see the
deployment steps still outstanding for migrations 038 and the scheduler.
