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

/** JSX prose wraps at 100 columns, so match copy against the whitespace-collapsed source. */
function flat(rel: string): string {
  return read(rel).replace(/\s+/g, " ");
}

const ABOUT = `${portal}/src/pages/portal/about.tsx`;
const LAYOUT = `${portal}/src/components/layout/patient-layout.tsx`;
const DIALOG = `${portal}/src/components/portal/results-unlock-dialog.tsx`;
const BELL = `${portal}/src/components/portal/patient-notifications-bell.tsx`;
const SHARED_BELL = `${portal}/src/components/comms/notifications-bell.tsx`;
const DASHBOARD = `${portal}/src/pages/portal/dashboard.tsx`;
const APP = `${portal}/src/App.tsx`;

test("the brand assets ship inside the portal package", () => {
  for (const file of [
    "ACE-MED-CEBU-LOGO.png",
    "NavbarFoot.png",
    "PatientDashboard_BG.png",
    "FooterImage.png",
  ]) {
    const abs = path.join(root, portal, "public", file);
    assert.ok(fs.existsSync(abs), `public/${file} must be committed with the app`);
    const head = [...fs.readFileSync(abs).subarray(0, 8)];
    assert.deepEqual(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${file} is a real PNG`);
  }
});

test("the About Our Hospital page is routed and linked from the sidebar", () => {
  const app = read(APP);
  assert.match(app, /import PortalAboutPage from "@\/pages\/portal\/about"/);
  assert.match(app, /<Route path="\/portal\/about" component=\{PortalAboutPage\} \/>/);

  const layout = read(LAYOUT);
  assert.match(layout, /\{ href: "\/portal\/about", label: "About Our Hospital", icon: Info, group: 2 \}/);
});

test("the About page carries the hospital copy verbatim", () => {
  const page = flat(ABOUT);
  assert.match(page, /ALLIED CARE EXPERTS \(ACE\) MEDICAL CENTER-CEBU stands as a beacon of healthcare excellence in the region\./);
  assert.match(page, /Our eight-story, state-of-the-art tertiary hospital represents the culmination of decades of medical expertise/);
  assert.match(page, /As the first hospital in Cebu fully owned, built, and managed by doctors themselves/);
  assert.match(page, /We commit to bring together outstanding specialists/);
  assert.match(page, /We are recognized as a leading tertiary Healthcare Center in improving and providing quality and cost effective health outcomes in Visayas and Mindanao with decade\./);
  for (const value of ["Accountability", "Compassion", "Excellence", "Integrity"]) {
    assert.ok(page.includes(`"${value}"`), `core value ${value} must be listed`);
  }
});

test("the About page is laid out as banner, one white container, artwork footer", () => {
  const page = read(ABOUT);
  // No white header: the facade band bleeds to the top edge and the chrome floats over it.
  assert.match(page, /<PatientLayout title="ABOUT OUR HOSPITAL" chromeless>/);
  assert.match(page, /className="relative -mx-3 -mt-5 overflow-hidden px-4 pb-12 pt-20/);
  assert.match(page, /publicAsset\("PatientDashboard_BG\.png"\)/);
  assert.match(page, />\s*ACE Medical Center – Cebu\s*</);
  assert.match(page, /Compassion\. Expertise\. A Healthier Cebu\./);
  // About, Mission, Vision and Core Values all live inside the single white container.
  assert.match(page, /rounded-2xl border border-\[#E3EDE7\] bg-white/);
  assert.match(page, /publicAsset\("building\.jpg"\)/, "the facade comes from the repo asset");
  assert.ok(
    page.indexOf("rounded-2xl border border-[#E3EDE7] bg-white") < page.indexOf("Our Core Values"),
    "the core values sit inside the container, not in a card of their own",
  );
  assert.ok(
    page.indexOf("Our Core Values") < page.indexOf('publicAsset("FooterImage.png")'),
    "the artwork band closes the page, after the container",
  );
  // Mission and Vision are icon | rule | text, side by side.
  assert.match(page, /grid gap-4 md:grid-cols-2/);
  assert.match(page, /rounded-2xl bg-\[#0B5C3B\] text-white/);
  assert.match(page, /rounded-2xl bg-\[#C8102E\] text-white/);
  assert.match(page, /w-px flex-shrink-0 bg-\[#0B5C3B\]\/20/);
  // The footer is the supplied artwork, not hand-built markup, and it bleeds past <main>'s
  // horizontal padding so neither edge of the band shows page background — the same left/right
  // inset the header facade band uses, which is what lines the two images up.
  assert.match(page, /publicAsset\("FooterImage\.png"\)/);
  assert.equal(page.includes("aboutfooter.png"), false, "the old footer artwork is gone");
  // A block-level wrapper with negative margins fills the bled width on its own, and the artwork
  // inside it is h-auto w-full, so it scales uniformly (never stretched) and its transparent curve
  // and rounded corners sit on the same dark green the band fades into — no white wedges.
  assert.match(
    page,
    /className="relative -mx-3 -mb-5 -mt-2 overflow-hidden sm:-mx-6 sm:-mt-3"\s+style=\{\{ background: "linear-gradient\(180deg, #03402A 0%, #012C19 100%\)" \}\}/,
    "the artwork spans the full content width on a green backdrop",
  );
  assert.match(
    page,
    /className="pointer-events-none block h-auto w-full"/,
    "the band is scaled, not distorted, and never sized by a fixed height",
  );
  const hero = page.slice(page.indexOf("<section"), page.indexOf("</section>"));
  assert.match(hero, /-mx-3 -mt-5/, "the header band starts at the same inset as the footer");
  assert.match(hero, /sm:-mx-6/);
});

test("the sidebar shows the ACE emblem, the wordmark text and the footer artwork", () => {
  const layout = read(LAYOUT);
  assert.match(layout, /publicAsset\("ACE-MED-CEBU-LOGO\.png"\)/);
  assert.match(layout, /alt="ACE Medical Center - Cebu"/);
  assert.match(layout, />\s*ACE\s*</, "the wordmark reads exactly ACE");
  assert.match(layout, /Medical Center - Cebu/);
  assert.match(layout, /Patient Portal/);
  assert.match(layout, /publicAsset\("NavbarFoot\.png"\)/);
  // The whole artwork must stay visible on short screens: natural aspect, never cropped.
  assert.match(layout, /h-auto max-h-\[45vh\] w-full object-contain object-bottom/);
  assert.match(layout, /maskImage/, "the footer artwork fades into the rail instead of showing a box");
  // The old white logo card, the hand-drawn leaf watermark and the facade behind the artwork are gone.
  assert.equal(layout.includes("logo_ace.png"), false);
  assert.equal(layout.includes("LeafWatermark"), false);
  assert.equal(layout.includes("BuildingBackdrop"), false);
});

test("the sidebar rail rules separate the page groups from Sign out", () => {
  const layout = read(LAYOUT);
  assert.match(layout, /item\.group !== visible\[index - 1\]\.group/, "a rule is drawn between groups");
  assert.match(layout, /mx-5 my-2\.5 block h-px bg-white\/15/);
  const groups = [...layout.matchAll(/group: (\d)/g)].map((m) => m[1]);
  assert.deepEqual(groups, ["1", "1", "1", "1", "2", "2"], "Dashboard…Messages, then About and Help");
});

test("the patient bell opens a scrollable preview instead of a page", () => {
  const layout = read(LAYOUT);
  const bell = read(BELL);
  assert.equal(layout.includes('href="/portal/notifications"'), false, "no more full-page navigation");
  assert.match(layout, /<PatientNotificationsBell unreadCount=\{unreadCount\} onBanner=\{onBanner\} \/>/);
  assert.match(bell, /<Popover open=\{open\} onOpenChange=\{setOpen\}>/);
  // Newest first comes from the API (ORDER BY created_at DESC); the panel caps its height and scrolls.
  assert.match(bell, /fetchPortalNotifications\(\{ page: 1, limit: 15 \}\)/);
  assert.match(bell, /max-h-\[22rem\] overflow-y-auto/);
  assert.match(bell, /enabled: Boolean\(portalAuth\.token\) && open/);
  assert.match(bell, /markPortalNotificationRead/);
  assert.match(bell, /markAllPortalNotificationsRead/);
  assert.match(bell, /notificationHref\(item, "patient"\)/);
  assert.match(bell, /setLocation\("\/portal\/notifications"\)/, "View all still reaches the page");
  // The staff, doctor and admin bells already behave this way; they must keep the same shape.
  const shared = read(SHARED_BELL);
  assert.match(shared, /max-h-\[22rem\] overflow-y-auto/);
  assert.match(shared, /fetchNotifications\(\{ page: 1, limit: 15 \}\)/);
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

test("the dashboard opens with the hero band and separates the titles with a rule", () => {
  const dash = read(DASHBOARD);
  assert.match(dash, /publicAsset\("PatientDashboard_BG\.png"\)/);
  assert.match(dash, /Your Health,/);
  assert.equal(dash.includes("Welcome to the"), false, "the old greeting is replaced");
  assert.equal(
    dash.includes("ACE Medical Center – Cebu"),
    false,
    "the hospital name belongs in the sidebar, not the hero",
  );
  assert.match(dash, /text-\[1\.5rem\] font-extrabold leading-\[1\.1\][^"]*sm:text-\[1\.85rem\]/);
  assert.match(dash, />\s*Our Commitment\s*</);
  assert.match(dash, /Quality Care\./);
  assert.match(dash, /Accessible Records\./);
  assert.match(dash, /For Everyone\./);
  assert.match(dash, /bg-clip-text text-transparent/, "the heading is gradient-set, not plain text");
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
