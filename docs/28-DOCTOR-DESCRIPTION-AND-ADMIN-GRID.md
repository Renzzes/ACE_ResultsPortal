# Admin → Our Doctors card grid, doctor Description, About footer artwork swap

**Date:** 2026-12-24
**Status:** Implemented in source; **not deployed to production**
**Scope:** Admin → Our Doctors page, `dbo.hospital_doctors`, `/admin/our-doctors`, `/portal/doctors`,
patient `/portal/about` footer

---

## Goal

1. **About footer.** Replace `aboutfooter.png` with `FooterImage.png` and line the band up with the
   header facade image instead of floating it inside the padded column.
2. **Admin → Our Doctors looks like the sample.** The table becomes a card grid; the Add Doctor
   block becomes a photo tile plus labelled fields with Clear / Add Doctor buttons on the right.
3. **A Description per doctor.** New field in the Add Doctor container, placed under the Doctor Name
   box without re-cutting the row.
4. **Read Description.** Every card in Doctors List gets a button that opens a dialog with the whole
   record — photo, specialty, status, the full description and the added/updated dates. Same button on
   the patient portal's Our Doctors cards, shown only when the doctor actually has a description.

---

## Pending manual step

`docs/migration/sql/035_add_doctor_description.sql` — run it in SSMS against **ACE_ResultsPortal**
before the deploy is used. It only adds `description NVARCHAR(2000) NULL`; it is guarded by
`COL_LENGTH` so it is safe to re-run, and it throws if the database is not `ACE_ResultsPortal` or if
migration 034 has not been applied. Nothing in this repo runs it.

Until it is run the app still works: `hasDescriptionColumn()` in
[lib/db/src/repos/hospital-doctors.ts](file:///E:/ACERPTS/ACE-Results-Portal-Manager/work/ae-candidate/lib/db/src/repos/hospital-doctors.ts)
caches one `COL_LENGTH` lookup and the repository drops the column from its SELECT / INSERT / UPDATE,
so every doctor reads back with `description: null` rather than the whole directory 500-ing.

---

## What changed

| File | Change |
| --- | --- |
| `artifacts/ace-results-portal/public/FooterImage.png` | New asset. Copied from the reference tree and trimmed to its alpha box (2172×724 → 2140×225): the supplied file is 71 % transparent padding around the band, which would have shown as a blank gap. |
| `artifacts/ace-results-portal/public/aboutfooter.png` | Deleted — superseded by `FooterImage.png`. |
| `artifacts/ace-results-portal/src/pages/portal/about.tsx` | Footer `<img>` now points at `FooterImage.png` and sits in a full-bleed `<section>` backed with the band's own dark green, so it reads edge to edge like the header image. |
| `docs/migration/sql/035_add_doctor_description.sql` | New migration, manual execution only. |
| `lib/db/src/repos/hospital-doctors.ts` | `description` on the type, the mapped rows and both write paths; `hasDescriptionColumn()` gates every statement that names the column. |
| `artifacts/api-server/src/lib/formatters.ts` | `formatOurDoctor` returns `description`. |
| `artifacts/api-server/src/routes/admin.ts` | `MAX_OUR_DOCTOR_DESCRIPTION_LEN = 2_000`, `parseOurDoctorDescriptionInput` (blank → null, over-limit → 400), wired into POST and PATCH. |
| `lib/api-spec/openapi.yaml` | `description` on the `OurDoctor` schema (and its `required` list) and on both request bodies. |
| `artifacts/ace-results-portal/src/lib/admin-api.ts` | `OurDoctorItem.description`, plus the create input and the patch union. |
| `artifacts/ace-results-portal/src/pages/admin/our-doctors.tsx` | Rewritten: tinted Add Doctor card with a dashed photo tile, icon-inset fields, Description textarea under the name, Clear / Add Doctor row; `AdminTable` replaced by a 1/2/3/4-column card grid; new Read Description dialog. |
| `artifacts/ace-results-portal/src/pages/portal/dashboard.tsx` | `PortalDoctorCard` gains an optional Read Description button (`h-full` + `mt-auto`), new `DoctorDescriptionDialog`, and `AllDoctorsDialog` forwards the handler after closing itself. |
| `scripts/src/test-our-doctors-and-portal-password.ts` | 6 → 9 tests. |
| `scripts/src/test-portal-about-and-branding.ts` | Asset list and the About layout assertions now use `FooterImage.png`; asserts the hero and footer share the same horizontal inset. |
| `scripts/package.json` | `test-doctor-notes-comments-expiry` entry added — the file existed but had no script, so it could not be run by name. |

---

## Decisions

**The footer image was trimmed, not re-drawn.** `FooterImage.png` measures 2172×724 but every opaque
pixel sits between y 256 and y 472. Rendered at `w-full h-auto` that is a ~250 px transparent strip
above and below the band, which reads as a gap between the card and the footer. Cropping to the alpha
bounding box (plus 4 px for the antialiased edge) keeps the artwork pixel-for-pixel and makes the band
behave like the header image: full-bleed, `h-auto`, edges flush with `<main>`.

**Trimming was not enough — the band is now backed with its own green.** The first screenshot showed
white wedges at the top-left and top-right. The artwork's top edge is a concave curve and its bottom
corners are rounded, so even inside the alpha box most of the canvas is transparent: the opaque pixels
start at y 36 on the left, dip to y 131 in the middle and rise to y 11 at the right. `h-auto` cannot
fix that, and stretching the image to fill would distort it. The `<img>` is now wrapped in a
block-level `<section>` that carries `linear-gradient(180deg,#03402A,#012C19)` — the two greens sampled
from the artwork's own body (top-left `#023F24`, base `#012C17`) — so the transparent areas read as a
continuation of the band, the bottom corners go square, and the image still scales uniformly. The
wrapper needs no `w-[calc()]`: negative margins on a block element widen the box on their own.

**Description is optional everywhere.** Name and specialty keep `parseOurDoctorTextField` (blank is a
400). Description gets its own parser where `""`, missing and whitespace-only all mean NULL, so an
admin can clear a bio without a separate endpoint. The textarea caps at 2000 in the browser and the
API re-checks it; the column is `NVARCHAR(2000)`.

**The card keeps the sample's two actions.** The old table had a shield button to toggle visibility.
The sample card has only a pencil and a trash icon, so `Hide from portal` / `Show in portal` moved into
the Read Description dialog next to `Edit details`. Same PATCH, same `isActive`, one less button.

**Specialty icons are derived from the text, not stored.** The sample shows a different glyph per
specialty. Rather than add another column, `specialtyIcon()` matches on the words admins type
(`pediatr`, `orthop`, `radiol`, …) and falls back to a stethoscope. `Scalpel`, `Lungs` and `Female` are
not in the pinned lucide 0.545 build, so surgery uses a syringe, pulmonology the wind glyph and
OB-GYN `Venus`.

**The search box now also matches descriptions**, so an admin hunting for "fellowship in Mumbai" gets
the right card.

**The patient card gets the same button, but only when there is something to read.**
`PortalDoctorCard` renders Read Description inside `{doctor.description ? … : null}`, so a doctor with
no bio produces the exact card that shipped before — same height, same spacing, nothing reflowed. When
a row does mix both kinds, the card is `h-full` and the button wrapper is `mt-auto w-full pt-5`, so the
buttons land on one baseline instead of floating under short names. `View All Doctors` closes before the
bio dialog opens; the two never stack.

---

## Verification

- `pnpm run typecheck` clean; `pnpm --filter @workspace/ace-results-portal run build` clean (10.5 s),
  `dist/public/FooterImage.png` emitted and `aboutfooter.png` gone.
- `test-our-doctors-and-portal-password` — 10/10.
- `test-portal-about-and-branding` — 10/10.
- The nine portal UI suites — 96/96.
- `test-contract` (OpenAPI ↔ Express route parity) — 7/7.
- Not run: the app against a live database. `035` has not been executed, so the description round-trip
  (write → read → dialog) is verified by source review only.

---

## Notes

The cropped `FooterImage.png` is 423 KB. The About page now ships three PNGs and one JPEG; the earlier
4.11 MB note in `docs/27` still stands for the dashboard assets.
