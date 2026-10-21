/**
 * Issue A: Patients table Assigned Physician column uses the same care-team ∪
 * non-archived result_physicians union as the patient portal.
 * Isolated unit / contract tests — no live DB, no production patient data.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildAssignedPhysicianUnion } from "../../artifacts/api-server/src/lib/portal-assigned-doctors";
import {
  assignedPhysicianDisplayNames,
  assignedPhysiciansEmptyLabel,
  physicianInitials,
} from "../../artifacts/ace-results-portal/src/lib/staff-patients-api";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function care(
  id: number,
  lastName: string,
  firstName: string,
  assignedAt = new Date("2024-06-01T00:00:00.000Z"),
) {
  return { id, lastName, firstName, assignedAt };
}

function user(
  id: number,
  lastName: string,
  firstName: string,
  opts: { isActive?: boolean; role?: string } = {},
) {
  return {
    id,
    lastName,
    firstName,
    isActive: opts.isActive ?? true,
    role: opts.role ?? "physician",
  };
}

test("1. result-only physician appears in the union", () => {
  const rows = buildAssignedPhysicianUnion({
    careTeam: [],
    resultOnlyUsers: [user(10, "Reyes", "Ana")],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.id, 10);
  assert.match(rows[0]!.name, /Reyes/);
});

test("2. care-team-only physician appears in the union", () => {
  const rows = buildAssignedPhysicianUnion({
    careTeam: [care(7, "Cruz", "Ben")],
    resultOnlyUsers: [],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.id, 7);
  assert.match(rows[0]!.name, /Cruz/);
});

test("3. both sources union without duplicate IDs", () => {
  const rows = buildAssignedPhysicianUnion({
    careTeam: [care(7, "Cruz", "Ben")],
    resultOnlyUsers: [user(7, "Cruz", "Ben"), user(10, "Reyes", "Ana")],
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((r) => r.id).sort((a, b) => a - b),
    [7, 10],
  );
});

test("4. physician on multiple results appears once (dedupe by id)", () => {
  // Callers pass distinct result-only users; duplicate ids must still collapse.
  const rows = buildAssignedPhysicianUnion({
    careTeam: [],
    resultOnlyUsers: [user(10, "Reyes", "Ana"), user(10, "Reyes", "Ana")],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.id, 10);
});

test("5. archived-result assignments excluded at SQL (portal parity); inactive result-only skipped", () => {
  const resultPhysicians = read("lib/db/src/repos/result-physicians.ts");
  const batchFn = resultPhysicians.slice(
    resultPhysicians.indexOf("export async function listPhysicianIdsForPatients"),
    resultPhysicians.indexOf("export async function listAssignmentsForResult"),
  );
  assert.match(batchFn, /status <> N'archived'/);
  assert.match(batchFn, /INNER JOIN dbo\.results r/);
  // Single-patient helper delegates to the same batched filter.
  assert.match(resultPhysicians, /listPhysicianIdsForPatients\(\[patientId\]\)/);

  const rows = buildAssignedPhysicianUnion({
    careTeam: [care(1, "Active", "Care")],
    resultOnlyUsers: [
      user(2, "Gone", "Doc", { isActive: false }),
      user(3, "Nurse", "Pat", { role: "nurse" }),
      user(4, "Ok", "Md"),
    ],
  });
  assert.deepEqual(
    rows.map((r) => r.id).sort((a, b) => a - b),
    [1, 4],
  );
});

test("6. empty assignments → directory empty-state dash", () => {
  const rows = buildAssignedPhysicianUnion({ careTeam: [], resultOnlyUsers: [] });
  assert.equal(rows.length, 0);
  assert.equal(assignedPhysiciansEmptyLabel([]), "—");
  assert.equal(assignedPhysiciansEmptyLabel(undefined), "—");
  assert.equal(assignedPhysicianDisplayNames([]).length, 0);
});

test("7. one physician shows the name; several show avatars with every name on hover", () => {
  const assigned = [
    { id: 1, name: "Cruz, Ben" },
    { id: 2, name: "Reyes, Ana" },
  ];
  assert.deepEqual(assignedPhysicianDisplayNames(assigned), ["Cruz, Ben", "Reyes, Ana"]);
  assert.equal(assignedPhysiciansEmptyLabel(assigned), "Cruz, Ben, Reyes, Ana");
  assert.equal(physicianInitials("Cruz, Ben"), "CB");
  assert.equal(physicianInitials("Dr. Jr., Salonga"), "JS");
  assert.equal(physicianInitials("Dr. test, test"), "TT");
  assert.equal(physicianInitials("Dr."), "DR");

  const page = read("artifacts/ace-results-portal/src/pages/patients/index.tsx");
  const cell = page.slice(
    page.indexOf("function AssignedPhysiciansCell"),
    page.indexOf("function formatCount"),
  );
  assert.match(cell, /physicians\.length === 1/);
  assert.match(cell, /\{only\.name\}/);
  assert.match(cell, /physicianInitials\(physician\.name\)/);
  assert.match(cell, /key=\{physician\.id\}/);
  // Every assigned physician stays reachable, not only the avatars shown.
  assert.match(cell, /aria-label=\{`Assigned physicians: \$\{names\}`\}/);
  assert.match(cell, /physicians\.map\(\(physician\) => \(\s*<li key=\{physician\.id\}>\{physician\.name\}<\/li>/);
  assert.match(cell, /\+\{overflow\}/);
});

test("8. GET /patients uses batched directory helper (no per-patient N+1)", () => {
  const patientsRoute = read("artifacts/api-server/src/routes/patients.ts");
  const doctorsLib = read("artifacts/api-server/src/lib/portal-assigned-doctors.ts");
  const resultPhysicians = read("lib/db/src/repos/result-physicians.ts");

  const listStart = patientsRoute.indexOf('router.get("/patients"');
  const listEnd = patientsRoute.indexOf('router.get("/patients/directory-summary"');
  const listHandler = patientsRoute.slice(listStart, listEnd);

  assert.match(listHandler, /listDirectoryAssignedPhysiciansForPatients\(patientIds\)/);
  assert.doesNotMatch(listHandler, /listAssignedPhysiciansForPatients\(patientIds\)/);
  assert.doesNotMatch(listHandler, /listPortalAssignedDoctors\(/);
  assert.doesNotMatch(listHandler, /for\s*\(.*patientIds/);

  assert.match(doctorsLib, /listAssignedPhysiciansForPatients\(patientIds\)/);
  assert.match(doctorsLib, /listPhysicianIdsForPatients\(patientIds\)/);
  assert.match(doctorsLib, /findUsersByIds/);
  assert.match(doctorsLib, /buildAssignedPhysicianUnion/);

  assert.match(resultPhysicians, /export async function listPhysicianIdsForPatients/);
  assert.match(resultPhysicians, /status <> N'archived'/);
  assert.match(resultPhysicians, /patient_id IN \(\$\{list\}\)/);
});

test("portal single-patient helper still uses the shared merge", () => {
  const doctorsLib = read("artifacts/api-server/src/lib/portal-assigned-doctors.ts");
  assert.match(doctorsLib, /export async function listPortalAssignedDoctors/);
  assert.match(doctorsLib, /buildAssignedPhysicianUnion/);
  assert.match(read("artifacts/api-server/src/routes/portal.ts"), /listPortalAssignedDoctors/);
});
