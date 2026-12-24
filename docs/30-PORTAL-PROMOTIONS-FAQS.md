# Patient-portal Promotions and Updates + FAQs

**Date:** 2026-12-24
**Status:** Implemented in source; **migrations 036 and 037 have not been run yet**
**Scope:** `docs/migration/sql/036_create_portal_promotions.sql`, `037_create_portal_faqs.sql`,
`lib/db/src/repos/{promotions,faqs}.ts`, `artifacts/api-server/src/routes/{admin,portal}.ts`,
`artifacts/ace-results-portal/src/pages/{admin/promotions,admin/faqs,portal/dashboard}.tsx`,
`scripts/src/test-portal-promotions-faqs.ts`

---

## Goal

Two admin-managed content blocks on the patient dashboard, plus the dashboard layout change:

- **Promotions and Updates** — an image carousel of hospital promos, health programs and announcements.
- **FAQs** — common questions whose answers open in a dialog.
- The patient identity card becomes three columns and stops showing Edit Profile, Date of Birth and
  Latest Result.

---

## Step 1 — create the two tables (SSMS, you run this)

Both files are `MANUAL EXECUTION ONLY`. Run them against `ACE_ResultsPortal` only:

1. `docs/migration/sql/036_create_portal_promotions.sql`
2. `docs/migration/sql/037_create_portal_faqs.sql`

Until each is run, the matching admin screen answers **503** with the filename to execute, and the
patient dashboard simply omits the block (a missing table reads as an empty list, never an error).
Both scripts are guarded by `DB_NAME()` and `OBJECT_ID()`, so re-running them is harmless and they
cannot touch `LiveDB_ACE`, `ShanScheduler`, `ACE_PatientPortal` or `CodeGeneratorDB`.

No restart is needed afterwards: the table-presence probe re-runs while the table is absent.

---

## Step 2 — publish content (Admin Portal, `super_admin` only)

Two nav entries appear under **Clinical operations**:

| Screen | What you do |
| --- | --- |
| Promotions and Updates | Upload a banner image, name the slide, set the order, toggle Active |
| FAQs | Type the question and the answer, set the order, toggle Active |

- Banners follow one standard size: **1600 × 900 px (16:9)**. The browser centre-crops and rescales any
  larger landscape image to exactly that (avatars stay at 512 px) and stores it inline in
  `NVARCHAR(MAX)`, the same way doctor photos are stored. Portrait sources, anything below 1200 × 675,
  and anything outside a 1.3–2.6 aspect ratio are refused with the reason, not silently cropped. The
  server re-checks the data-URL shape and caps it at ~1.5 MB.
  (Doc 32 replaced the earlier "downscale to 1400 px, accept anything" behaviour.)
- A slide **requires** an image: unlike a doctor photo, the picture is the content.
- Titles cap at 150 characters, questions at 300, answers at 2000 — matching the SQL column widths.
- Every add/edit/delete writes an `audit_logs` row (`edit` / `delete`).

---

## Step 3 — what the patient sees

**Identity card** — three columns split by hairlines: identity (avatar, Patient ID pill, name, age,
phone, email) | Assigned Doctors | Appointments. On narrow screens the columns stack with a top
border instead of a left border.

- Edit Profile is gone from the card; it remains available from the account menu in the header.
- Date of Birth stays in the card (`45 years old · DOB: March 4, 1981`) — see
  `docs/31-PORTAL-APPOINTMENTS-BOOKING.md`. Latest Result was dropped.
- "Sex —" was dropped too: no gender column exists in `dbo.patients`, so it advertised an empty field.

**Promotions and Updates** — megaphone icon, subtitle, `View All` when there is more than one slide,
the banner with round prev/next arrows, the slide title underneath, and dot indicators. It advances
every 7 s and only when more than one slide exists. `alt` carries the title, so the content survives a
blocked image. `View All` opens every slide in a scrollable dialog.

**FAQs** — chat-bubble icon, subtitle, and the first three active questions (`FAQ_PREVIEW_COUNT = 3`) as a
row with a chevron. The list itself neither scrolls nor grows: three rows give the card a height that never
depends on how many FAQs the admin published, so it cannot resize the Our Doctors column beside it, and
`View All` already reaches every question. Clicking a row
opens the answer in a dialog; nothing expands inline. `View All` navigates to `/portal/faqs`, the
searchable full list added in `docs/31-PORTAL-APPOINTMENTS-BOOKING.md`.
Doc 32 set the carousel frame to 16:9; doc 33 replaced the two-row scrolling version with this fixed three
rows.

---

## Decisions

- **New tables, not `announcements`.** Announcements are targeted text with an expiry and have no
  image anywhere in their pipeline; a promo is artwork. Reusing them would have meant adding an image
  column and audience semantics to a table three other portals read.
- **No body/link column on a slide.** Promo copy is designed into the artwork by whoever uploads it, so
  a second text field would contradict the image. The title is the list label and the accessible name.
- **Dialog instead of accordion.** An expanding answer pushes the cards below it down and reflows the
  column; a dialog keeps the container fixed.
- **`sort_order` + `is_active`, ordered `sort_order ASC, id ASC`.** Identical to Our Doctors, so admin
  behaviour is already familiar and the portal never shows unpublished rows.

---

## Verify

```
pnpm.cmd run typecheck
pnpm.cmd --dir scripts run test-contract
pnpm.cmd --dir scripts run test-portal-promotions-faqs        # 12 assertions
pnpm.cmd --dir scripts run test-our-doctors-and-portal-password
```

`test-portal-promotions-faqs` also asserts the negative cases: no runtime DDL, no patient write route,
and that the dashboard no longer contains Edit Profile, Date of Birth, Latest Result or the old
sidebar appointments panel.

---

## Deploy

The Manager only builds from a clean tree, so commit first, then **Resolve → Build (isolated) →
Deploy to production**. Patients see the new blocks as soon as 036/037 have been run; before that the
portal side renders the empty state and the admin side shows the setup message.
