/**
 * The hospital facade behind the sidebar navigation on the Staff, Doctor and Patient portals.
 * Purely decorative, so the tests guard the properties that make it safe to ship: the asset
 * exists, every portal renders it, it never receives pointer events or reaches the a11y tree,
 * it resolves through publicAsset() so a non-root BASE_URL still works, and the navigation it
 * sits behind is stacked above it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const portal = "artifacts/ace-results-portal";
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const layouts = {
  staff: `${portal}/src/components/layout/staff-layout.tsx`,
  doctor: `${portal}/src/components/layout/doctor-layout.tsx`,
};

const patientLayout = read(`${portal}/src/components/layout/patient-layout.tsx`);

const backdrop = read(`${portal}/src/components/layout/building-backdrop.tsx`);

test("the building image ships inside the portal package, not the reference tree", () => {
  const file = path.join(root, portal, "public", "building.jpg");
  assert.ok(fs.existsSync(file), "public/building.jpg must be committed with the app");
  const head = fs.readFileSync(file).subarray(0, 3);
  assert.deepEqual([...head], [0xff, 0xd8, 0xff], "the asset must be a real JPEG, not a renamed text file");
});

test("every portal sidebar renders the building backdrop", () => {
  for (const [name, file] of Object.entries(layouts)) {
    const source = read(file);
    assert.match(source, /import \{ BuildingBackdrop \} from "@\/components\/layout\/building-backdrop"/, `${name} imports it`);
    assert.match(source, /<BuildingBackdrop/, `${name} renders it`);
  }
});

test("the backdrop is decoration, not content", () => {
  assert.match(backdrop, /aria-hidden/, "screen readers must not announce the building");
  assert.match(backdrop, /alt=""/, "the image carries no alternative text");
  assert.match(backdrop, /pointer-events-none/, "it must never swallow a click meant for a nav item");
});

test("it resolves through publicAsset so a deployed sub-path still finds the image", () => {
  assert.match(backdrop, /publicAsset\("building\.jpg"\)/);
  assert.doesNotMatch(backdrop, /src="\/building\.jpg"/, "a hard-coded root path breaks under a non-root BASE_URL");
});

test("navigation is stacked above the backdrop", () => {
  // An absolutely positioned child paints above in-flow siblings, so every sidebar that gains the
  // backdrop has to give its content an explicit stacking position.
  assert.match(backdrop, /z-0/, "the backdrop declares its layer");
  for (const [name, file] of Object.entries(layouts)) {
    assert.match(read(file), /z-10/, `${name} lifts its content above the backdrop`);
  }
});

test("it fades by masking, not by gradient over a coloured rail", () => {
  assert.match(backdrop, /maskImage/, "a transparent colour stop interpolates toward transparent black and hazes the rail");
  assert.match(backdrop, /WebkitMaskImage/, "Safari needs the prefixed property");
});

test("the patient rail is branded artwork instead of the building facade", () => {
  // The footer artwork already carries the facade, so a second building image behind it reads as
  // two stacked photos. The artwork is shown whole — natural aspect, capped height — because
  // object-cover cropped the A+ emblem away on short viewports.
  assert.equal(patientLayout.includes("BuildingBackdrop"), false);
  assert.match(patientLayout, /publicAsset\("NavbarFoot\.png"\)/);
  assert.match(patientLayout, /h-auto max-h-\[45vh\] w-full object-contain object-bottom/);
});
