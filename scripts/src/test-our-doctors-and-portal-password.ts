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
  assert.match(route, /MAX_OUR_DOCTOR_PHOTO_LEN = 700_000/);
  assert.match(route, /\(jpeg\|jpg\|png\|webp\);base64,/);
});

test("the portal only ever sees active doctors and needs a portal session", () => {
  const route = read(PORTAL_ROUTE);
  const handler = route.slice(route.indexOf('router.get("/portal/doctors"'));
  assert.match(handler, /requirePortalAuth/);
  assert.match(handler, /listDoctors\(\{ activeOnly: true \}\)/);
});

test("admin page and portal container carry Profile and Specialty only", () => {
  const page = read(ADMIN_PAGE);
  assert.match(page, /title="Our Doctors"/);
  assert.match(page, /headers=\{\["Profile", "Specialty", "Status", ""\]\}/);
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
