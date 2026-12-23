/**
 * About Our Hospital page, sidebar branding assets, the collapsible Forgot Access Code panel
 * and the dashboard welcome band. Source-contract tests — no live DB, no browser.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const portal = "artifacts/ace-results-portal";

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const ABOUT = `${portal}/src/pages/portal/about.tsx`;
const LAYOUT = `${portal}/src/components/layout/patient-layout.tsx`;
const DIALOG = `${portal}/src/components/portal/results-unlock-dialog.tsx`;
const DASHBOARD = `${portal}/src/pages/portal/dashboard.tsx`;
const APP = `${portal}/src/App.tsx`;

test("the three brand assets ship inside the portal package", () => {
  for (const file of ["ACE-MED-CEBU-LOGO.png", "NavbarFoot.png", "PatientDashboard_BG.png"]) {
    const abs = path.join(root, portal, "public", file);
    assert.ok(fs.existsSync(abs), `public/${file} must be committed with the app`);
    const head = [...fs.readFileSync(abs).subarray(0, 8)];
    assert.deepEqual(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${file} is a real PNG`);
  }
});

test("the About Our Hospital page is routed, linked and carries the hospital copy verbatim", () => {
  const app = read(APP);
  assert.match(app, /import PortalAboutPage from "@\/pages\/portal\/about"/);
  assert.match(app, /<Route path="\/portal\/about" component=\{PortalAboutPage\} \/>/);

  const layout = read(LAYOUT);
  assert.match(layout, /\{ href: "\/portal\/about", label: "About Our Hospital", icon: Info \}/);

  const page = read(ABOUT);
  assert.match(page, /<PatientLayout title="ABOUT OUR HOSPITAL">/);
  assert.match(page, /About Our Hospital/);
  assert.match(page, /ALLIED CARE EXPERTS \(ACE\) MEDICAL CENTER-CEBU stands as a beacon of healthcare/);
  assert.match(page, /As the first hospital in Cebu fully owned, built, and managed by doctors themselves/);
  assert.match(page, /We commit to bring together outstanding specialists/);
  assert.match(page, /leading tertiary Healthcare Center in improving and providing/);
  for (const value of ["Accountability", "Compassion", "Excellence", "Integrity"]) {
    assert.ok(page.includes(`"${value}"`), `core value ${value} must be listed`);
  }
  assert.match(page, /publicAsset\("building\.jpg"\)/, "the facade comes from the repo asset");
  assert.match(page, /publicAsset\("PatientDashboard_BG\.png"\)/);
});

test("the sidebar shows the ACE emblem, the wordmark text and the footer artwork", () => {
  const layout = read(LAYOUT);
  assert.match(layout, /publicAsset\("ACE-MED-CEBU-LOGO\.png"\)/);
  assert.match(layout, /alt="ACE Medical Center - Cebu"/);
  assert.match(layout, />\s*ACE\s*</, "the wordmark reads exactly ACE");
  assert.match(layout, /Medical Center - Cebu/);
  assert.match(layout, /Patient Portal/);
  assert.match(layout, /publicAsset\("NavbarFoot\.png"\)/);
  assert.match(layout, /object-cover object-bottom/, "the artwork spans the rail instead of floating in it");
  assert.match(layout, /maskImage/, "the footer artwork fades into the rail instead of showing a box");
  // The old white logo card, the hand-drawn leaf watermark and the facade behind the artwork are gone.
  assert.equal(layout.includes("logo_ace.png"), false);
  assert.equal(layout.includes("LeafWatermark"), false);
  assert.equal(layout.includes("BuildingBackdrop"), false);
});

test("Forgot Access Code stays collapsed until the patient clicks it", () => {
  const dialog = read(DIALOG);
  assert.match(dialog, /const \[forgotOpen, setForgotOpen\] = useState\(false\)/);
  assert.equal(dialog.includes("setForgotOpen(true)"), false, "expiry must not auto-expand the panel");
  assert.match(dialog, /\{forgotOpen && \(/);
  assert.match(dialog, /aria-expanded=\{forgotOpen\}/);
});

test("the dashboard banner carries the page chrome and fades out at its base", () => {
  const layout = read(LAYOUT);
  const dash = read(DASHBOARD);
  assert.match(layout, /chromeless = false/, "the layout can drop its white top bar");
  assert.match(layout, /\? "pt-scroll relative flex-1 overflow-y-auto px-3 py-5 sm:px-6"/);
  assert.match(dash, /<PatientLayout title="DASHBOARD" chromeless>/);
  // Bell, avatar and the mobile hamburger live inside the banner; the search box does not.
  assert.match(layout, /accountControls\(true\)/);
  assert.match(layout, /pointer-events-auto flex items-center gap-1 rounded-full bg-\[#0A4A33\]\/45/);
  assert.ok(
    dash.indexOf("PatientDashboard_BG.png") < dash.indexOf("Patient identity card"),
    "the greeting and its fade mask sit above the identity card",
  );
  assert.match(dash, /maskImage: "linear-gradient\(to bottom, black 58%, transparent 100%\)"/);
});

test("the dashboard opens with the welcome band and separates the titles with a rule", () => {
  const dash = read(DASHBOARD);
  assert.match(dash, /publicAsset\("PatientDashboard_BG\.png"\)/);
  assert.match(dash, /Welcome to the/);
  assert.match(dash, /Your secure and convenient access to your medical records/);
  // The hero title, a full-height vertical rule, then the documents heading, all in one container.
  assert.match(dash, /w-px flex-shrink-0 self-stretch bg-\[#CFE3D7\] lg:block/);
  assert.ok(
    dash.indexOf("Your Diagnostic Results") < dash.indexOf("self-stretch bg-[#CFE3D7]"),
    "the rule sits after the hero title",
  );
  assert.ok(
    dash.indexOf("self-stretch bg-[#CFE3D7]") < dash.indexOf("Available Document"),
    "the rule sits before the documents heading",
  );
  // Leaf artwork sits behind the View All pill and is larger than the old 8rem strip.
  assert.match(dash, /absolute right-3 top-5 z-0 h-\[13rem\][^"]*sm:h-\[15rem\]/);
});
