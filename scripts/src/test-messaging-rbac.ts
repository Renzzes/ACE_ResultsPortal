import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  canAssociatePatientInMessage,
  canManageAnnouncements,
  canMessageRole,
} from "../../artifacts/api-server/src/lib/messaging-rbac";
import { parseAllowedTargetTypes } from "../../lib/db/src/repos/announcements";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function section(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} is missing`);
  return source.slice(start);
}

test("staff can message physician and admin, not other staff", () => {
  assert.equal(canMessageRole("laboratory", "physician"), true);
  assert.equal(canMessageRole("laboratory", "super_admin"), true);
  assert.equal(canMessageRole("laboratory", "medical_records"), true);
  assert.equal(canMessageRole("laboratory", "radiology"), false);
  assert.equal(canMessageRole("laboratory", "patient"), false);
});

test("physician can message staff and admin, not other physicians", () => {
  assert.equal(canMessageRole("physician", "laboratory"), true);
  assert.equal(canMessageRole("physician", "super_admin"), true);
  assert.equal(canMessageRole("physician", "physician"), false);
});

test("physician can message patient at role level (assignment enforced in routes)", () => {
  assert.equal(canMessageRole("physician", "patient"), true);
});

test("admin can message staff and physicians", () => {
  assert.equal(canMessageRole("super_admin", "laboratory"), true);
  assert.equal(canMessageRole("super_admin", "physician"), true);
  assert.equal(canMessageRole("medical_records", "physician"), true);
});

test("admin can message patient at role level", () => {
  assert.equal(canMessageRole("super_admin", "patient"), true);
  assert.equal(canMessageRole("medical_records", "patient"), true);
});

test("only super_admin can manage announcements", () => {
  assert.equal(canManageAnnouncements("super_admin"), true);
  assert.equal(canManageAnnouncements("medical_records"), false);
  assert.equal(canManageAnnouncements("physician"), false);
  assert.equal(canManageAnnouncements("laboratory"), false);
});

test("patients cannot associate patient context; may message care team roles", () => {
  assert.equal(canAssociatePatientInMessage("patient"), false);
  assert.equal(canAssociatePatientInMessage("physician"), true);
  assert.equal(canMessageRole("patient", "physician"), true);
  assert.equal(canMessageRole("patient", "medical_records"), true);
  assert.equal(canMessageRole("patient", "laboratory"), false);
  assert.equal(canMessageRole("patient", "patient"), false);
});

test("the CHECK constraint body is read the way SQL Server stores it", () => {
  const migrated =
    "([target_type]='all_staff' OR [target_type]='all_physicians' OR [target_type]='department' OR [target_type]='all_patients')";
  assert.deepEqual(parseAllowedTargetTypes(migrated), [
    "all_staff",
    "all_physicians",
    "department",
    "all_patients",
  ]);
  const stillOn007 =
    "([target_type]='all_staff' OR [target_type]='all_physicians' OR [target_type]='department')";
  assert.equal(parseAllowedTargetTypes(stillOn007).includes("all_patients"), false);
});

test("an audience the database cannot store is named before SQL Server rejects it", () => {
  const route = read("artifacts/api-server/src/routes/announcements.ts");
  assert.match(route, /async function unsupportedTargetTypes\(/);
  assert.equal(route.match(/await unsupportedTargetTypes\(/g)?.length, 3);
  assert.match(
    route,
    /Run docs\/migration\/sql\/009_announcement_target_patients\.sql against ACE_ResultsPortal/,
  );
  // Nothing is half-written: the audience is checked before the row is touched.
  const create = section(route, 'router.post("/announcements"');
  assert.ok(create.indexOf("unsupportedTargetTypes(") < create.indexOf("insertAnnouncement("));
  const edit = section(route, 'router.patch("/announcements/:id"');
  assert.ok(edit.indexOf("unsupportedTargetTypes(") < edit.indexOf("updateAnnouncement("));
  const revise = section(route, 'router.post("/announcements/:id/revise"');
  assert.ok(revise.indexOf("unsupportedTargetTypes(") < revise.indexOf("reviseAnnouncement("));
  assert.doesNotMatch(create, /req\.query\.(database|table|schema|sql)/);
});

test("the admin is told why a draft could not be saved", () => {
  const page = read("artifacts/ace-results-portal/src/pages/admin/announcements.tsx");
  assert.match(page, /apiError\(formError, "Could not save announcement\."\)/);
  assert.match(page, /data\?\.error/);
});
