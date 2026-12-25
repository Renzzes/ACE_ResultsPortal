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
const FRAME = "artifacts/ace-results-portal/src/components/portal/doctor-profile-frame.tsx";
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

test("the Add Doctor container is a banner card with a dashed photo dropzone", () => {
  const page = read(ADMIN_PAGE);
  assert.match(page, /function AddDoctorBannerArt\(\)/, "the clipboard artwork is drawn, not an asset");
  assert.match(page, /<AddDoctorBannerArt \/>/);
  assert.match(
    page,
    /AdminCard className="mb-4 overflow-hidden border-\[#D7EBDD\] bg-white p-0"/,
    "one white card with the band painted across its top",
  );
  assert.match(page, /from-\[#EAF8F0\] via-\[#F2FBF6\] to-\[#D8F1E5\]/);
  assert.match(page, /text-\[#12233F\]">Add Doctor<\/h2>/);
  assert.match(page, /<ImagePlus className="h-16 w-16 text-\[#0B5C3B\]" strokeWidth=\{1\.5\} \/>/);
  assert.match(page, /Upload a clear photo of the doctor\./);
  assert.match(page, />\s*Choose Photo\s*<\/button>/);
  assert.match(page, /JPG, PNG \(Max 5 MB\)/);
  assert.match(page, /rows=\{6\}/);
  assert.match(page, /\{description\.length\} \/ \{MAX_DESCRIPTION_LEN\}/);
  // The pending photo previews in the frame the patient will actually see.
  assert.match(page, /<DoctorProfileFrame[\s\S]{0,200}className="w-36"/);
  assert.equal(page.includes("Upload Photo"), false, "the old button label is gone");
  assert.equal(
    /A PNG with the background removed/.test(page),
    false,
    "the upload hint stays to one line, as in the sample",
  );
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
  // The photo presentation is the only thing the card changed: same name, pill and button below it.
  assert.match(card, /<DoctorProfileFrame photo=\{doctor\.photoDataUrl\} name=\{doctor\.fullName\} \/>/);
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

test("the doctor photo sits in the skewed SVG frame, not a circle", () => {
  const frame = read(FRAME);

  // One path, used twice: the clipPath that masks the photo and the stroke that borders it. That is what
  // makes the green outline follow the exact shape of the photograph.
  assert.match(
    frame,
    /const FRAME_PATH =\s*\n?\s*"M53\.4 43\.3Q60 14 90 14L200 14Q230 14 223\.4 43\.3L196\.6 160\.7Q190 190 160 190L50 190Q20 190 26\.6 160\.7Z";/,
  );
  assert.match(frame, /<clipPath id=\{clipId\}>\s*<path d=\{FRAME_PATH\} \/>\s*<\/clipPath>/);
  assert.match(frame, /stroke=\{STROKE\}/);
  assert.equal(
    /polygon\(|clip-path:\s*polygon|skew[XY]?\(|transform:\s*skew/.test(frame),
    false,
    "no polygon clip and no CSS skew, both of which distort the corner radii",
  );
  assert.equal(frame.includes("rounded-full"), false, "no circular avatar in the frame component");

  // ACE green at 3.5 units over a light-green to mint gradient.
  assert.match(frame, /const STROKE = "#159B50";/);
  assert.match(frame, /const STROKE_WIDTH = 3\.5;/);
  assert.match(frame, /const FILL_FROM = "#EAFBF1";/);
  assert.match(frame, /const FILL_TO = "#A9E9C6";/);

  // The plus is a corner mark tucked into the top-right, not a second subject over the face.
  assert.match(frame, /const BADGE_PATH = plusPath\(199, 45, 13, 4\);/);
  assert.match(frame, /stroke="#FFFFFF" strokeWidth="3"/);

  // Layer order from the spec: background shape, photograph, green outline, white plus.
  const layers = [
    { name: "lifted edge", at: frame.indexOf("transform={EDGE_OFFSET}") },
    { name: "gradient background", at: frame.indexOf("url(#${gradientId})") },
    { name: "photograph", at: frame.indexOf("clipPath={`url(") },
    { name: "green outline", at: frame.indexOf("strokeWidth={STROKE_WIDTH}") },
    { name: "white plus", at: frame.indexOf('stroke="#FFFFFF"') },
  ];
  for (const layer of layers) assert.ok(layer.at > 0, `${layer.name} is rendered`);
  assert.deepEqual(
    [...layers].map((l) => l.at).sort((a, b) => a - b),
    layers.map((l) => l.at),
    "layers are painted in the specified order",
  );

  // The photograph is centred and filled, never stretched: slice preserves its aspect ratio.
  assert.match(frame, /preserveAspectRatio="xMidYMid slice"/);
  assert.equal(/preserveAspectRatio="none"/.test(frame), false, "none would distort the photo");

  // objectPosition is the per-doctor escape hatch for a subject that is not centred in its own photo.
  assert.match(frame, /objectPosition\?: string;/);
  assert.match(frame, /function axisOffset\(value: string \| undefined, fallback: number\)/);
  assert.match(frame, /const over = px !== 0\.5 \|\| py !== 0\.5 \? POSITION_RANGE : 0;/);

  // The empty state reuses the same frame, badge and dimensions instead of a separate placeholder.
  assert.match(frame, /function DoctorSilhouette/);
  assert.match(frame, /<DoctorSilhouette \/>/);
  assert.equal(frame.includes("rounded-full") || frame.includes("initials"), false);

  // Unique ids per instance: url(#…) resolves document-wide, and a row of doctors shares the page.
  assert.match(frame, /const uid = useId\(\)\.replace\(\/\[\^a-zA-Z0-9\]\/g, ""\);/);
  assert.match(frame, /aria-label=\{name\}/);
  assert.match(frame, /role="img"/);

  // Responsive: the frame keeps its ratio and scales with the card.
  assert.match(frame, /aspect-\[6\/5\]/);
  assert.match(frame, /className="h-full w-full/);

  // Props follow the spec: photo, name, objectPosition, className.
  assert.match(frame, /photo: string \| null \| undefined;/);
  assert.match(frame, /name: string;/);
  assert.match(frame, /className\?: string;/);

  // Every portal surface that used a circle now uses the frame, and nothing else was redesigned.
  const dashboard = read(DASHBOARD);
  assert.match(
    dashboard,
    /import \{ DoctorProfileFrame \} from "@\/components\/portal\/doctor-profile-frame";/,
  );
  assert.equal(dashboard.includes("DoctorPortrait"), false, "the superseded component is gone");
  assert.equal(dashboard.includes("doctorInitials"), false, "no initials placeholder is left in the portal");
  assert.equal(
    (dashboard.match(/<DoctorProfileFrame/g) ?? []).length,
    2,
    "the shared card and the Read Description dialog",
  );
  assert.match(dashboard, /<DoctorProfileFrame photo=\{doctor\.photoDataUrl\} name=\{doctor\.fullName\} \/>/);
  assert.match(dashboard, /className="mx-auto w-40"/);
});


test("the results illustration fades behind the text on phones, unchanged from sm up", () => {
  const dashboard = read(DASHBOARD);
  assert.match(
    dashboard,
    /object-right-top opacity-30 sm:right-6 sm:h-\[15rem\] sm:opacity-60/,
    "the leaf art sits under the paragraph on mobile, so it needs to be faint there and untouched on desktop",
  );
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

test("every account type needs eight characters and nothing else", () => {
  const policy = read(POLICY);
  assert.match(policy, /export const PORTAL_MIN_PASSWORD_LEN = 8;/);
  assert.match(policy, /password\.length >= PORTAL_MIN_PASSWORD_LEN/);
  assert.match(policy, /password\.length <= PORTAL_MAX_PASSWORD_LEN/);
  assert.match(policy, /Password must be at least \$\{PORTAL_MIN_PASSWORD_LEN\} characters\./);
  assert.equal(policy.includes("/\\d/.test"), false, "no digit requirement");
  assert.equal(policy.includes("[A-Z]"), false, "no uppercase requirement");
  assert.equal(policy.includes("special"), false, "no symbol requirement");

  // Registration delegates to the same rule instead of carrying its own copy.
  const registration = read("artifacts/api-server/src/lib/portal-registration.ts");
  assert.match(registration, /const isStrongPassword = isValidPortalPassword;/);
  assert.equal(registration.includes("/\\d/.test(value)"), false);

  // An admin-set patient password goes through the policy too.
  const reset = read("artifacts/api-server/src/routes/patients.ts");
  assert.match(reset, /if \(!isValidPortalPassword\(newPassword\)\)/);
  assert.match(reset, /res\.status\(400\)\.json\(\{ error: PORTAL_PASSWORD_REQUIREMENTS_MSG \}\)/);

  const register = read("artifacts/ace-results-portal/src/pages/register.tsx");
  assert.match(register, /\.min\(8, "Password must be at least 8 characters"\)/);
  assert.match(register, /minLength=\{8\}/);

  const adminPatients = read("artifacts/ace-results-portal/src/pages/admin/patients.tsx");
  assert.equal(adminPatients.includes("STRONG_PASSWORD"), false);
  assert.match(adminPatients, /minLength=\{8\}/);
  assert.equal(adminPatients.includes("Any password is accepted"), false);

  const change = read("artifacts/ace-results-portal/src/pages/portal/change-password.tsx");
  assert.match(change, /if \(newPassword\.length < 8\) \{/);
  assert.match(change, /minLength=\{8\}/);

  const recover = read("artifacts/ace-results-portal/src/pages/recover.tsx");
  assert.match(recover, /if \(newPassword\.length < 8\) \{/);
  assert.match(recover, /minLength=\{8\}/);

  // Staff, admin and doctor surfaces already enforced eight, and keep doing so.
  assert.match(read("artifacts/ace-results-portal/src/components/admin/account-dialog.tsx"), /minLength = 8/);
  for (const rel of [
    "artifacts/ace-results-portal/src/pages/users/new.tsx",
    "artifacts/ace-results-portal/src/pages/settings/index.tsx",
    "artifacts/ace-results-portal/src/pages/admin/settings.tsx",
    "artifacts/ace-results-portal/src/components/staff/settings-dialog.tsx",
    "artifacts/ace-results-portal/src/components/doctor/settings-dialog.tsx",
    "artifacts/ace-results-portal/src/components/doctor/forced-password-dialog.tsx",
    "artifacts/ace-results-portal/src/components/admin/accounts-manager.tsx",
  ]) {
    assert.match(read(rel), /length < 8/, `${rel} keeps the eight-character floor`);
  }
  assert.match(read("lib/api-zod/src/generated/api.ts"), /export const createUserBodyPasswordMin = 8;/);
  assert.match(read("lib/api-spec/openapi.yaml"), /minLength: 8/);

  // Sign-in is never length-gated, or accounts created under the earlier rule would be locked out.
  assert.equal(read("artifacts/ace-results-portal/src/pages/login.tsx").includes("minLength"), false);
});
