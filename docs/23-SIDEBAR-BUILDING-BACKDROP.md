# Portal Sidebars — Hospital Facade Backdrop

**Date:** 2026-11-12
**Status:** Implemented in source; **not deployed to production**
**Reference UI:** User screenshot (visual only — the screenshot's nav labels exist nowhere in this repo and were not adopted)

---

## Goal

Put `building.jpg` at the bottom of the navigation rail in the **Staff**, **Doctor** and **Patient** portals, faded so the rail colour still reads through it. No behaviour change — decoration only.

Admin Control was left untouched: the request named three portals only.

---

## What changed

| File | Change |
| --- | --- |
| `artifacts/ace-results-portal/public/building.jpg` | Added (1400×700 JPEG, 126 KB). The image previously existed only in the read-only reference tree `E:\ace-results-portal-source`; it was never in this repo, so a deployed build could not have found it. |
| `src/components/layout/building-backdrop.tsx` | New `BuildingBackdrop({ opacity, height })` component. |
| `src/components/layout/staff-layout.tsx` | `SidebarBody` root → `relative … overflow-hidden`, backdrop mounted at default opacity; brand header and `StaffNav` given `relative z-10`. |
| `src/components/layout/doctor-layout.tsx` | Same, at `opacity={0.2} height="10rem"`. Three content wrappers given `relative z-10`. |
| `src/components/layout/patient-layout.tsx` | Backdrop added inside `SidebarBrand` after the existing `LeafWatermark` at `opacity={0.45} height="11rem"`. The desktop rail and the mobile drawer share `SidebarBrand`, so both are covered by one edit. |
| `scripts/src/test-portal-sidebar-branding.ts` | New suite, 6 tests. |
| `scripts/package.json` | Registered `test-portal-sidebar-branding`. |

---

## Decisions

**Mask, not gradient overlay.** The obvious implementation is an absolutely-positioned `bg-gradient-to-t` div over the image. That was rejected: a `transparent` colour stop interpolates toward *transparent black*, so a 12rem band over the `#0F3D2E`-family rails haze visibly grey. `mask-image: linear-gradient(to top, black 22%, transparent 96%)` erases the *image* instead of tinting it, so whatever rail colour is behind stays exact. `WebkitMaskImage` is set alongside it for Safari.

**Painting order is explicit.** An `absolute z-0` child paints *above* in-flow non-positioned siblings, so nav items sat on top of the photo by accident in some rails and under it in others. Every sidebar's content wrappers now carry `relative z-10` and the backdrop carries `z-0`; the test asserts both tokens per layout so a future refactor cannot silently drop them.

**Per-portal opacity.** The rails differ, so one opacity cannot serve all three: staff (`--st-rail`, dark green) keeps the default 0.55; doctor (`--doc-sidebar: 0 0% 100%`, white) drops to 0.2 or the photo overwhelms the labels; patient sits at 0.45 next to its existing watermark.

**`publicAsset()` rather than `/building.jpg`.** The portal can be served under a deployed sub-path; a literal root path 404s there. Guarded by a test that fails on any hard-coded `/building.jpg`.

**Decorative markup only.** `aria-hidden`, empty `alt`, `pointer-events-none`, `loading="lazy"`, `decoding="async"`. The image never receives clicks and never reaches the accessibility tree or screen-reader announcements.

---

## Verification

- `pnpm -C scripts run test-portal-sidebar-branding` → 6/6 pass.
- `pnpm -C scripts run typecheck` → clean.
- Portal build → `✓ built in 10.89s`; `dist/public/building.jpg` present and referenced from the bundled JS.
- Not visually confirmed in a browser: the in-app browser tab is hidden so `requestAnimationFrame` never fires. Rendered appearance must be confirmed on the deployed preview.
