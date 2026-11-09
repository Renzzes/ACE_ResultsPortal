/**
 * Doctor Portal clinic appointments + doctor temporary-password recovery.
 * Source-text and pure-function assertions only; no database connection.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DOCTOR_RECOVERY_ACK_MESSAGE } from "../../artifacts/api-server/src/lib/doctor-recovery.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const recoveryRoute = read("artifacts/api-server/src/routes/support.ts");
const doctorRecovery = read("artifacts/api-server/src/lib/doctor-recovery.ts");
const usersRoute = read("artifacts/api-server/src/routes/users.ts");
const authRoute = read("artifacts/api-server/src/routes/auth.ts");
const physicianRoute = read("artifacts/api-server/src/routes/physician.ts");
const formatters = read("artifacts/api-server/src/lib/formatters.ts");
const usersRepoSource = read("lib/db/src/repos/users.ts");
const clinicRepoSource = read("lib/db/src/repos/scheduler-appointments.ts");
const specSource = read("lib/api-spec/openapi.yaml");
const migration = read("docs/migration/sql/024_user_scheduler_doctor_id.sql");
const overviewSource = read("artifacts/ace-results-portal/src/pages/physician/overview.tsx");
const appointmentsPage = read("artifacts/ace-results-portal/src/pages/physician/appointments.tsx");
const doctorLib = read("artifacts/ace-results-portal/src/lib/doctor-appointments.ts");
const clinicUi = read("artifacts/ace-results-portal/src/components/doctor/clinic-appointments.tsx");
const doctorLayout = read("artifacts/ace-results-portal/src/components/layout/doctor-layout.tsx");
const accountDialog = read("artifacts/ace-results-portal/src/components/admin/account-dialog.tsx");
const accountsManager = read("artifacts/ace-results-portal/src/components/admin/accounts-manager.tsx");

function section(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} is missing`);
  return source.slice(start);
}

test("doctor recovery keeps the existing acknowledgement wording", () => {
  assert.equal(
    DOCTOR_RECOVERY_ACK_MESSAGE,
    "If these details match a physician account, the appropriate support team will process the request.",
  );
  assert.match(recoveryRoute, /res\.status\(202\)\.json\(\{ message: DOCTOR_RECOVERY_ACK_MESSAGE \}\)/);
});

test("doctor recovery emails a plaintext temporary password before touching the hash", () => {
  const flow = doctorRecovery;
  const sendAt = flow.indexOf("await sendPortalEmail(");
  const persistAt = flow.indexOf("usersRepo.setUserPassword(");
  assert.ok(sendAt > 0 && persistAt > 0);
  assert.ok(sendAt < persistAt, "a delivery failure must not lock the doctor out");
  assert.match(flow, /Temporary password: \$\{temporaryPassword\}/);
  assert.match(flow, /must set a new password immediately after signing in/);
});

test("doctor recovery matches an active physician account only", () => {
  assert.match(doctorRecovery, /user\.role !== "physician"/);
  assert.match(doctorRecovery, /!user\.isActive/);
  assert.match(doctorRecovery, /resolvePatientPortalEmail\(user\.email\)/);
  assert.match(doctorRecovery, /accountEmail !== input\.email/);
  // The response never depends on whether an account matched: callers always answer 202.
  assert.match(doctorRecovery, /kind: "no_match"/);
});

test("doctor recovery sets the forced-change flag and revokes live sessions", () => {
  const persist = section(doctorRecovery, "const passwordHash = await hashPassword(temporaryPassword)");
  assert.match(persist, /setUserPassword\(user\.id, passwordHash, true, \{/);
  assert.match(persist, /mustChangePassword: true/);
  assert.match(persist, /passwordExpiresAt: expiresAt/);
  assert.match(persist, /authSessionsRepo\.revokeAllForUser\(user\.id\)/);
});

test("recovery request cannot smuggle a password in", () => {
  assert.match(doctorRecovery, /typeof data\.password === "string" \|\| typeof data\.newPassword === "string"/);
});

test("changing a password clears the forced-change flag", () => {
  assert.match(authRoute, /setUserPassword\(user\.id, newHash, false, \{ clearForcedChange: true \}\)/);
  assert.match(formatters, /mustChangePassword: u\.mustChangePassword === true/);
});

test("scheduler doctor id column is added by one guarded, nullable migration", () => {
  assert.match(migration, /USE \[ACE_ResultsPortal\]/);
  assert.match(migration, /COL_LENGTH\(N'dbo\.users', N'scheduler_doctor_id'\) IS NULL/);
  assert.match(migration, /ALTER TABLE dbo\.users ADD scheduler_doctor_id NVARCHAR\(50\) NULL/);
  // Login must keep working before the migration runs, so the shared column list is untouched.
  assert.doesNotMatch(migration, /user_columns|USER_COLUMNS/i);
  assert.match(migration, /MANUAL EXECUTION ONLY/i);
});

test("reading the link degrades when the column is missing", () => {
  assert.match(usersRepoSource, /COL_LENGTH\(N'dbo\.users', N'scheduler_doctor_id'\)/);
  assert.match(usersRepoSource, /export async function schedulerDoctorIdColumnExists/);
  assert.match(usersRepoSource, /export async function findSchedulerDoctorId\b/);
  assert.match(usersRepoSource, /export async function findSchedulerDoctorIdsByIds/);
  assert.match(usersRepoSource, /export async function setUserSchedulerDoctorId/);
  assert.match(usersRoute, /res\.status\(503\)\.json\(\{ error: SCHEDULER_DOCTOR_ID_SCHEMA_MSG \}\)/);
});

test("link format is validated server-side and restricted to physicians", () => {
  assert.match(usersRepoSource, /\^\[A-Za-z0-9\]\[A-Za-z0-9\._-\]\*\$/);
  assert.match(usersRoute, /parseSchedulerDoctorIdInput/);
  assert.match(usersRoute, /schedulerDoctor\.value !== null && nextRole !== "physician"/);
  assert.match(usersRoute, /setUserSchedulerDoctorId\(\s*user\.id,\s*linksSchedulerDoctor \? schedulerDoctor\.value : null/);
});

test("clinic appointment SQL is read-only and scoped to one doctor and window", () => {
  const builder = section(clinicRepoSource, "function buildDoctorClinicSelect");
  const body = builder.slice(0, builder.indexOf("function mapDoctorClinicRow"));
  assert.match(body, /^SELECT TOP \(2000\)/m);
  assert.match(body, /FROM dbo\.Appointments a/);
  assert.match(body, /LEFT JOIN dbo\.Doctors d ON d\.ID = a\.DoctorID/);
  assert.match(body, /WHERE a\.DoctorID = @doctorId/);
  assert.match(body, /a\.AppointmentDate BETWEEN @fromDate AND @toDate/);
  assert.match(body, /DESK_APPOINTMENT_STATUSES\.map/);
  assert.match(section(clinicRepoSource, "export async function findDoctorClinicAppointments"), /assertReadOnlySelect\(selectSql\)/);
  assert.match(section(clinicRepoSource, "export async function findDoctorClinicAppointments"), /\.input\("doctorId", sql\.VarChar\(50\), doctorId\)/);
});

test("clinic appointment SQL never selects contact details or notes", () => {
  const builder = section(clinicRepoSource, "function buildDoctorClinicSelect");
  const body = builder.slice(0, builder.indexOf("function mapDoctorClinicRow"));
  assert.doesNotMatch(body, /PatientContactNumber/);
  assert.doesNotMatch(body, /PatientEmail/);
  assert.doesNotMatch(body, /a\.Notes/);
});

test("appointments endpoint is the signed-in doctor's own, never a caller-supplied id", () => {
  assert.match(physicianRoute, /router\.get\(\s*"\/physician\/appointments",\s*requireAuth,\s*requireRole\("physician"\)/);
  const handler = section(physicianRoute, '"/physician/appointments"');
  const beforeNextRoute = handler.slice(0, handler.indexOf("router.get(", 40));
  assert.doesNotMatch(beforeNextRoute, /req\.query\.doctorId|req\.body\.doctorId|req\.params\./);
  assert.match(beforeNextRoute, /usersRepo\.findSchedulerDoctorId\(req\.user!\.userId\)/);
  assert.match(beforeNextRoute, /status: "unmapped", from, to, appointments: \[\]/);
  // An unlinked doctor never reaches ShanScheduler.
  const unmapAt = beforeNextRoute.indexOf('status: "unmapped"');
  const queryAt = beforeNextRoute.indexOf("findDoctorClinicAppointments");
  assert.ok(unmapAt > 0 && queryAt > unmapAt);
});

test("openapi documents the link, the forced flag and the appointments endpoint", () => {
  assert.match(specSource, /  \/physician\/appointments:/);
  assert.match(specSource, /operationId: listPhysicianAppointments/);
  assert.match(specSource, /schedulerDoctorId:/);
  assert.match(specSource, /mustChangePassword:/);
  assert.match(specSource, /enum: \[ok, unmapped, unavailable\]/);
});

test("portal fetches the doctor's own window instead of the old stub", () => {
  assert.match(doctorLib, /customFetch<ClinicAppointmentsResponse>\(\s*`\/api\/physician\/appointments\?\$\{q\.toString\(\)\}`/);
  assert.doesNotMatch(doctorLib, /Physician appointment scheduling is not connected yet/);
  assert.match(doctorLib, /response\.status === "unavailable"/);
  assert.match(doctorLib, /appointmentReference: row\.appointmentReference/);
  assert.match(doctorLib, /reasonForVisit: row\.reasonForVisit/);
});

test("clinic card shows only name, reference and reason", () => {
  const card = section(clinicUi, "export function ClinicAppointmentCard");
  const body = card.slice(0, card.indexOf("function Detail"));
  assert.match(body, /\{appointment\.patientName\}/);
  assert.match(body, /\{appointment\.appointmentReference \|\| "—"\}/);
  assert.match(body, /\{appointment\.reasonForVisit \|\| "No reason recorded"\}/);
  assert.doesNotMatch(body, /patientHisId|specialtyName|departmentName|doctorName/);
});

test("card click opens the full appointment dialog", () => {
  assert.match(clinicUi, /export function ClinicAppointmentDetailDialog/);
  assert.match(clinicUi, /Booked in ShanScheduler/);
  assert.match(overviewSource, /<ClinicAppointmentCard/);
  assert.match(overviewSource, /onSelect=\{\(appointment\) => setOpenAppointment\(appointment\)\}/);
  assert.match(overviewSource, /<ClinicAppointmentDetailDialog/);
  assert.match(appointmentsPage, /onClick=\{\(\) => setOpenAppointment\(row\)\}/);
  assert.match(appointmentsPage, /<ClinicAppointmentDetailDialog/);
});

test("today's appointment counts are computed, not hardcoded zeros", () => {
  assert.doesNotMatch(overviewSource, /\{label\} 0/);
  assert.doesNotMatch(overviewSource, /value="0"\s*\n\s*label="Today's Appointments"/);
  assert.match(overviewSource, /fetchDoctorAppointments\(\{ from: selectedApptIso, to: selectedApptIso \}\)/);
  assert.match(overviewSource, /daySummary\.inProgress/);
  assert.doesNotMatch(overviewSource, /Scheduling is not available in ACE Results Portal yet/);
});

test("temporary doctor password forces a change before the portal is usable", () => {
  assert.match(doctorLayout, /<ForcedPasswordChangeDialog \/>/);
  const gate = read("artifacts/ace-results-portal/src/components/doctor/forced-password-dialog.tsx");
  assert.match(gate, /auth\.user\?\.mustChangePassword === true/);
  assert.match(gate, /useChangePassword\(\)/);
  assert.match(gate, /mustChangePassword: false/);
});

test("scheduler link is edited on the doctor account dialog only", () => {
  assert.match(accountDialog, /kind === "doctor" && mode === "edit"/);
  assert.match(accountDialog, /label="Scheduler Doctor ID"/);
  assert.match(accountDialog, /schedulerDoctorId: ""/);
  assert.match(accountsManager, /schedulerDoctorId: account\.schedulerDoctorId \?\? ""/);
  assert.match(accountsManager, /kind === "doctor" \? \{ schedulerDoctorId: schedulerDoctorId \|\| null \} : \{\}/);
});
