/**
 * Our Doctors directory + relaxed patient-portal password policy.
 * Source-contract tests — no live DB, no DDL, no password strength enforcement.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const ADMIN_ROUTE = "artifacts/api-server/src/routes/admin.ts";
const PORTAL_ROUTE = "artifacts/api-server/src/routes/portal.ts";
const REPO = "lib/db/src/repos/hospital-doctors.ts";
const MIGRATION = "docs/migration/sql/034_create_hospital_doctors.sql";
const DASHBOARD = "artifacts/ace-results-portal/src/pages/portal/dashboard.tsx";
const PORTRAIT = "artifacts/ace-results-portal/src/components/portal/doctor-portrait.tsx";
const PHOTO_LIB = "artifacts/ace-results-portal/src/lib/doctor-photo.ts";
const ADMIN_PAGE = "artifacts/ace-results-portal/src/pages/admin/our-doctors.tsx";
const POLICY = "artifacts/api-server/src/lib/portal-password-policy.ts";

test("Our Doctors is a curated table created by migration 034 only", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /MANUAL EXECUTION ONLY/);
  assert.match(sql, /USE \[ACE_ResultsPortal\];/);
  assert.match(sql, /CREATE TABLE dbo\.hospital_doctors/);
  assert.match(sql, /full_name\s+NVARCHAR\(150\)/);
  assert.match(sql, /specialty\s+NVARCHAR\(120\)/);
  assert.match(sql, /photo_data_url\s+NVARCHAR\(MAX\)/);
  assert.equal(sql.includes("LiveDB_ACE;"), false, "must never target the read-only HIS database");

  const repo = read(REPO);
  assert.equal(/CREATE TABLE|ALTER TABLE|DROP TABLE/.test(repo), false, "no runtime DDL");
  assert.match(repo, /OBJECT_ID\(N'dbo\.hospital_doctors', N'U'\)/);
});

test("admin Our Doctors endpoints are super_admin only and fail closed without the table", () => {
  const route = read(ADMIN_ROUTE);
  const calls = route.match(/router\.(get|post|patch|delete)\("\/admin\/our-doctors[^"]*",[^)]*\)/g) ?? [];
  assert.equal(calls.length, 4, "GET/POST collection and PATCH/DELETE item");
  for (const call of calls) {
    assert.match(call, /requireAuth/);
    assert.match(call, /requireRole\("super_admin"\)/);
  }
  assert.equal((route.match(/OUR_DOCTORS_MISSING_MESSAGE/g) ?? []).length, 5, "4 guards + definition");
  assert.match(route, /res\.status\(503\)\.json\(\{ error: OUR_DOCTORS_MISSING_MESSAGE \}\)/);
  assert.match(route, /MAX_OUR_DOCTOR_PHOTO_LEN = 1_500_000/);
  assert.match(route, /\(jpeg\|jpg\|png\|webp\);base64,/);
});

test("the portal only ever sees active doctors and needs a portal session", () => {
  const route = read(PORTAL_ROUTE);
  const handler = route.slice(route.indexOf('router.get("/portal/doctors"'));
  assert.match(handler, /requirePortalAuth/);
  assert.match(handler, /listDoctors\(\{ activeOnly: true \}\)/);
});

test("admin page and portal container carry Profile, Specialty and Description only", () => {
  const page = read(ADMIN_PAGE);
  assert.match(page, /title="Our Doctors"/);
  assert.match(page, /Add and manage the doctors shown in the Patient Portal \(Profile and Specialty\)\./);
  assert.equal(page.includes("Schedule"), false, "no schedule in the curated directory");

  const dashboard = read(DASHBOARD);
  assert.match(dashboard, /fetchPortalDoctors/);
  assert.match(dashboard, /no-doctors-illustration\.png/);
  assert.match(dashboard, /No Doctors Available/);
  // Must stay inside the left workspace column, above the Appointments/Messages sidebar,
  // otherwise the section spans the page and pushes the sidebar out of view.
  assert.ok(
    dashboard.indexOf("Our Doctors — curated directory") < dashboard.indexOf("<aside"),
    "Our Doctors belongs in the left column, not beside the grid",
  );
  // The workspace row stretches, and Our Doctors takes the leftover height, so its base
  // lines up with the bottom of the Appointments/Messages/Need Help column instead of ending short.
  assert.match(dashboard, /grid grid-cols-1 items-stretch gap-3/);
  assert.match(dashboard, /Our Doctors — curated directory[\s\S]{0,200}flex min-h-0 flex-1 flex-col/);
});

test("migration 035 adds the description column and the repo degrades without it", () => {
  const sql = read("docs/migration/sql/035_add_doctor_description.sql");
  assert.match(sql, /MANUAL EXECUTION ONLY/);
  assert.match(sql, /USE \[ACE_ResultsPortal\];/);
  assert.match(sql, /IF DB_NAME\(\) <> N'ACE_ResultsPortal'/);
  assert.match(sql, /OBJECT_ID\(N'dbo\.hospital_doctors', N'U'\) IS NULL/);
  assert.match(sql, /COL_LENGTH\(N'dbo\.hospital_doctors', N'description'\) IS NULL/);
  assert.match(sql, /ADD description NVARCHAR\(2000\) NULL/);
  assert.equal(/CREATE TABLE|DROP TABLE/.test(sql), false, "035 only widens 034's table");
  assert.equal(sql.includes("USE [LiveDB_ACE]"), false, "must never target the read-only HIS database");

  const repo = read(REPO);
  assert.match(repo, /description: string \| null;/);
  assert.match(repo, /hasDescriptionColumn/);
  assert.match(repo, /COL_LENGTH\(N'dbo\.hospital_doctors', N'description'\)/);
  assert.equal(/CREATE TABLE|ALTER TABLE|DROP TABLE/.test(repo), false, "no runtime DDL");
  assert.match(repo, /let descriptionColumnPresent = false;/);
  assert.match(
    repo,
    /if \(descriptionColumnPresent\) return true;/,
    "only a present column is remembered; 035 must take effect without an API restart",
  );
  assert.equal(
    /descriptionColumnPresent !== undefined/.test(repo),
    false,
    "a missing column must not stay cached for the life of the process",
  );
});

test("the admin API takes an optional description capped at 2000 characters", () => {
  const route = read(ADMIN_ROUTE);
  assert.match(route, /MAX_OUR_DOCTOR_DESCRIPTION_LEN = 2_000/);
  assert.match(route, /function parseOurDoctorDescriptionInput/);
  assert.match(route, /if \(value\.length > MAX_OUR_DOCTOR_DESCRIPTION_LEN\)/);
  assert.match(route, /const parsedDescription = parseOurDoctorDescriptionInput\(req\.body\?\.description\)/);
  assert.match(route, /description: parsedDescription\.value,/);
  assert.match(route, /description\?: string \| null;/);
  assert.match(route, /if \(req\.body\?\.description !== undefined\) \{/);
  assert.match(route, /patch\.description = parsed\.value;/);

  const formatters = read("artifacts/api-server/src/lib/formatters.ts");
  assert.match(formatters, /description: d\.description,/);

  const spec = read("lib/api-spec/openapi.yaml");
  assert.match(
    spec,
    /required: \[id, fullName, specialty, description, photoDataUrl, isActive, sortOrder, createdAt, updatedAt\]/,
  );
  assert.equal(
    (spec.match(/description: \{ type: \[string, "null"\], maxLength: 2000 \}/g) ?? []).length,
    2,
    "both the POST and the PATCH body document the field",
  );

  const client = read("artifacts/ace-results-portal/src/lib/admin-api.ts");
  assert.match(client, /description: string \| null;/);
  assert.match(client, /"fullName" \| "specialty" \| "description" \| "photoDataUrl" \| "isActive"/);
});

test("the doctors list is a card grid whose Read Description dialog shows everything", () => {
  const page = read(ADMIN_PAGE);
  assert.match(page, /Doctors List \(\{doctors\.length\}\)/);
  assert.match(page, /grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4/);
  assert.equal(page.includes("AdminTable"), false, "the table layout is replaced by cards");
  assert.match(page, /Search name or specialty…/);

  // The description box lives under the name input, in the same column, so the row is not re-cut.
  assert.ok(
    page.indexOf('text="Doctor Name"') < page.indexOf("Short profile shown to patients"),
    "description sits under the doctor name box",
  );
  assert.ok(
    page.indexOf("Short profile shown to patients") < page.indexOf('text="Specialty"'),
    "the specialty column stays to the right of the name+description column",
  );
  assert.match(page, /const MAX_DESCRIPTION_LEN = 2000/);
  assert.match(page, /maxLength=\{MAX_DESCRIPTION_LEN\}/);
  assert.match(page, /description: description\.trim\(\) \|\| null/);

  // Each card opens the collapsed details in a dialog.
  assert.match(page, /<BookOpen className=\{?"?h-3\.5 w-3\.5"?\s*\/>\s*Read Description/);
  assert.match(page, /onClick=\{\(\) => setViewing\(doctor\)\}/);
  assert.match(page, /<Dialog open=\{Boolean\(viewing\)\}/);
  assert.match(page, /whitespace-pre-line/, "the admin's line breaks survive");
  assert.match(page, /No description has been added for this doctor yet\./);
  assert.match(page, /formatDoctorDate\(viewing\.createdAt\)/);
  assert.match(page, /formatDoctorDate\(viewing\.updatedAt\)/);
  // Hiding a doctor moved into the dialog, so the card keeps only the sample's two actions.
  assert.match(page, /viewing\.isActive \? "Hide from portal" : "Show in portal"/);
  assert.match(page, /aria-label=\{`Edit \$\{doctor\.fullName\}`\}/);
  assert.match(page, /aria-label=\{`Delete \$\{doctor\.fullName\}`\}/);
});

test("patient doctor cards gain Read Description only when a description exists", () => {
  const dashboard = read(DASHBOARD);
  const card = dashboard.slice(
    dashboard.indexOf("function PortalDoctorCard"),
    dashboard.indexOf("function DoctorDescriptionDialog"),
  );
  assert.ok(dashboard.includes("function DoctorDescriptionDialog"), "the bio dialog exists");
  assert.match(card, /\{doctor\.description \? \(/, "no description, no button");
  assert.match(card, /onClick=\{\(\) => onReadDescription\(doctor\)\}/);
  assert.match(card, /<BookOpen className="h-3\.5 w-3\.5" \/>/);
  // A row of mixed cards must stay level: the card fills its grid cell and the button sits at its base.
  assert.match(card, /className="flex h-full flex-col items-center/);
  assert.match(card, /className="mt-auto w-full pt-5"/);
  // Without the button the card is exactly what it was before, so nothing reflows.
  assert.match(card, /<DoctorPortrait fullName=\{doctor\.fullName\} photoDataUrl=\{doctor\.photoDataUrl\} \/>/);
  assert.equal(
    card.includes("doctorInitials"),
    false,
    "the initials circle is replaced by the angled portrait frame",
  );

  assert.match(
    dashboard,
    /<PortalDoctorCard key=\{doc\.id\} doctor=\{doc\} onReadDescription=\{setDoctorBio\} \/>/,
  );
  // The View All dialog forwards the same handler and closes before the bio opens, so dialogs never stack.
  assert.match(dashboard, /<PortalDoctorCard key=\{doctor\.id\} doctor=\{doctor\} onReadDescription=\{onReadDescription\} \/>/);
  assert.match(dashboard, /onReadDescription=\{\(doc\) => \{\s*setAllDoctorsOpen\(false\);\s*setDoctorBio\(doc\);/);
  assert.match(dashboard, /<DoctorDescriptionDialog\s+doctor=\{doctorBio\}/);

  const dialog = dashboard.slice(dashboard.indexOf("function DoctorDescriptionDialog"));
  assert.match(dialog, /<Dialog open=\{Boolean\(doctor\)\} onOpenChange=\{onOpenChange\}>/);
  assert.match(dialog, /whitespace-pre-line/, "the admin's line breaks survive");
  assert.match(dialog, /\{doctor\.description\}/);
  assert.match(dialog, /About \{doctor\.fullName\}/);
});

test("the patient portrait is the artwork's angled frame, not a circle", () => {
  const portrait = read(PORTRAIT);

  // The exact path from the supplied sheet, in its own 240 × 160 box, so the shape matches rather than
  // approximating a lean with a skew (which would distort the corner radii).
  assert.match(
    portrait,
    /const PORTRAIT_PATH =\s*\n?\s*"M56 20H198C216 20 228 34 224 52L200 130C196 144 182 152 166 152H28C10 152 -2 138 2 120L26 42C30 28 44 20 56 20Z";/,
  );
  assert.match(portrait, /const PORTRAIT_VIEWBOX = "0 0 240 160";/);
  assert.match(portrait, /const PORTRAIT_FILL_FROM = "#E6F8EE";/);
  assert.match(portrait, /const PORTRAIT_FILL_TO = "#A8E7C4";/);
  assert.match(portrait, /const PORTRAIT_STROKE = "#16A34A";/);
  assert.match(portrait, /const PORTRAIT_EDGE = "#0FBE2C";/);

  // One path, three jobs: a clip for the photo, the lifted bottom-right edge, and the stroked outline.
  assert.match(portrait, /<clipPath id=\{clipId\}>\s*<path d=\{PORTRAIT_PATH\} \/>\s*<\/clipPath>/);
  assert.match(portrait, /<g clipPath=\{`url\(#\$\{clipId\}\)`\}>/);
  assert.match(portrait, /transform=\{PORTRAIT_EDGE_OFFSET\}/);
  assert.match(portrait, /strokeWidth="5"/);

  // A normal headshot fills the frame, top-anchored, so a landscape crop keeps the head. A cut-out PNG is
  // contained and bottom-anchored instead so the gradient reads around the doctor, as in the artwork.
  assert.match(portrait, /\? "xMidYMax meet" : "xMidYMin slice"/);
  assert.match(portrait, /photoDataUrl\.startsWith\("data:image\/png"\)/);
  // No photo: the same frame with a figure inside, so the card never renders an empty box.
  assert.match(portrait, /function PortraitSilhouette/);
  assert.match(portrait, /photoDataUrl \? \(/);

  // The lifted edge has to lean right as well as down, or it reads as a drop shadow under the whole card.
  assert.match(portrait, /const PORTRAIT_EDGE_OFFSET = "translate\(6 7\)";/);
  // And the plus badge has to sit clear of the top-right curve, or the clip cuts it in half.
  assert.match(portrait, /const PORTRAIT_BADGE_PATH = plusOutlinePath\(186, 50, 19, 5\.5\);/);

  // Gradient and clip ids are referenced by url(#…), so each instance needs its own.
  assert.match(portrait, /const uid = useId\(\)\.replace\(\/\[\^a-zA-Z0-9\]\/g, ""\);/);
  assert.match(portrait, /aria-label=\{fullName\}/);

  // The card grid and the View All dialog both render PortalDoctorCard, so one change covers both.
  const dashboard = read(DASHBOARD);
  assert.match(dashboard, /import \{ DoctorPortrait \} from "@\/components\/portal\/doctor-portrait";/);
  const cards = dashboard.match(/<DoctorPortrait /g) ?? [];
  assert.equal(cards.length, 1, "rendered from the shared card only");
});

test("a cut-out PNG survives upload with its transparency, an ordinary photo stays JPEG", () => {
  const lib = read(PHOTO_LIB);
  assert.match(lib, /function hasTransparentPixels\(ctx: CanvasRenderingContext2D/);
  // The canvas is not filled first, so the removed background is still alpha when it is read back.
  assert.equal(/ctx\.fillRect|ctx\.fillStyle/.test(lib), false, "no white matte before the alpha probe");
  assert.match(
    lib,
    /canvas\.toDataURL\(hasTransparentPixels\(ctx, canvas\.width, canvas\.height\) \? "image\/png" : "image\/jpeg", 0\.88\)/,
  );
  assert.match(lib, /getImageData\(0, 0, width, height\)/);
  assert.match(lib, /if \(data\[i\] !== 255\) return true;/);
  // A tainted canvas must not break the upload; JPEG is still right for an ordinary photo.
  assert.match(lib, /catch \{[\s\S]{0,120}A tainted canvas[\s\S]{0,120}return false;/);

  // The server ceiling has to fit a 512 px cut-out, and the admin is told why PNG is the better upload.
  const route = read(ADMIN_ROUTE);
  assert.match(route, /MAX_OUR_DOCTOR_PHOTO_LEN = 1_500_000/);
  const page = read(ADMIN_PAGE);
  assert.match(page, /background removed shows the green\s*\n?\s*portrait frame behind them/);
});

test("the Unlock & View Results button is gone and each document card unlocks itself", () => {
  const dashboard = read(DASHBOARD);
  assert.equal(dashboard.includes("Unlock &amp; View Results"), false);
  assert.equal(dashboard.includes("PortalDocumentPickerDialog"), false);
  assert.match(dashboard, /<DiagnosticDocumentCard/);
  assert.match(dashboard, /onOpen=\{\(\) => handlePickDocument\(result\.id\)\}/);
  assert.match(dashboard, /hasPortalResultGrant\(result\.id\)/);
  assert.match(dashboard, /openResultDocument\(target\)/);
  // The cards sit beside the hero in the one results container, and the page flows:
  // no fixed-height shell and no column that scrolls on its own.
  assert.equal(dashboard.includes('<PatientLayout title="DASHBOARD" fill>'), false);
  assert.equal(/xl:overflow-(hidden|auto|scroll)/.test(dashboard), false);
  assert.equal(dashboard.includes("min-h-[20rem]"), false);
});

test("patient portal passwords are accepted as typed, staff passwords keep their policy", () => {
  const policy = read(POLICY);
  assert.match(policy, /password\.length >= 1 && password\.length <= 128/);
  assert.equal(policy.includes("/\\d/.test"), false);
  assert.equal(policy.includes("[A-Z]"), false);

  const registration = read("artifacts/api-server/src/lib/portal-registration.ts");
  assert.equal(registration.includes("/\\d/.test(value)"), false);

  const reset = read("artifacts/api-server/src/routes/patients.ts");
  assert.match(reset, /if \(!newPassword \|\| newPassword\.length > 128\)/);

  const register = read("artifacts/ace-results-portal/src/pages/register.tsx");
  assert.match(register, /\.min\(1, "Password is required"\)/);

  const adminPatients = read("artifacts/ace-results-portal/src/pages/admin/patients.tsx");
  assert.equal(adminPatients.includes("STRONG_PASSWORD"), false);
  assert.match(adminPatients, /minLength=\{1\}/);

  const staffDialog = read("artifacts/ace-results-portal/src/components/admin/account-dialog.tsx");
  assert.match(staffDialog, /minLength = 8/);
});
