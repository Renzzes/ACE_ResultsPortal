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
import {
  SCHEDULER_DOCTOR_SEARCH_LIMIT,
  normalizeSchedulerDoctorQuery,
} from "../../lib/db/src/repos/scheduler-doctors.ts";
import { datesWithAppointments } from "../../artifacts/ace-results-portal/src/lib/doctor-appointments";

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
const adminRoute = read("artifacts/api-server/src/routes/admin.ts");
const doctorRepoSource = read("lib/db/src/repos/scheduler-doctors.ts");
const adminApi = read("artifacts/ace-results-portal/src/lib/admin-api.ts");
const picker = read("artifacts/ace-results-portal/src/components/admin/scheduler-doctor-picker.tsx");

function section(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} is missing`);
  return source.slice(start);
}

function templateLiteral(source: string, name: string): string {
  const match = source.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  assert.ok(match, `${name} template literal is missing`);
  return match[1]!;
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
  assert.match(usersRoute, /return \{ status: 503, error: SCHEDULER_DOCTOR_ID_SCHEMA_MSG \};/);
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
  assert.match(body, /DOCTOR_CLINIC_EXCLUDED_STATUSES\.map/);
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

test("the ShanScheduler link is chosen on the doctor account dialog, create and edit", () => {
  assert.match(accountDialog, /kind === "doctor" \?\s*\(/);
  assert.doesNotMatch(accountDialog, /kind === "doctor" && mode === "edit"/);
  assert.match(accountDialog, /<SchedulerDoctorPicker/);
  assert.match(accountDialog, /schedulerDoctorId: ""/);
  assert.match(accountsManager, /schedulerDoctorId: account\.schedulerDoctorId \?\? ""/);
  assert.match(accountsManager, /kind === "doctor" \? \{ schedulerDoctorId: schedulerDoctorId \|\| null \} : \{\}/);
});

test("the link can be chosen while creating the account, not only afterwards", () => {
  assert.match(
    accountsManager,
    /kind === "doctor" && next\.schedulerDoctorId\.trim\(\)[\s\S]{0,120}schedulerDoctorId: next\.schedulerDoctorId\.trim\(\)/,
  );
  const createUserBody = read("lib/api-zod/src/generated/api.ts");
  assert.match(createUserBody, /"role": zod\.enum\(\[[^\]]*'physician'\]\),\s*"schedulerDoctorId": zod\.string\(\)\.nullish\(\)/);
  assert.match(read("lib/api-client-react/src/generated/api.schemas.ts"), /schedulerDoctorId\?: string \| null;/);
  assert.match(specSource, /    UserInput:[\s\S]{0,700}schedulerDoctorId:/);
});

test("admin doctor search is super_admin only, SELECT-only and cannot be steered by the caller", () => {
  const route = section(adminRoute, '"/admin/scheduler-doctors"');
  assert.match(route, /requireAuth, requireRole\("super_admin"\)/);
  assert.match(route, /schedulerDoctorsRepo\.searchSchedulerDoctors\(term\)/);
  assert.match(route, /schedulerDoctorsRepo\.findSchedulerDoctorById\(exactId\)/);
  assert.doesNotMatch(route, /req\.query\.(database|table|server|schema|sql)/);
  assert.match(route, /Enter at least 2 characters to search ShanScheduler doctors\./);
});

test("the ShanScheduler doctor directory reads only identity columns", () => {
  const select = templateLiteral(doctorRepoSource, "DOCTOR_SELECT");
  assert.match(select, /^\s*SELECT TOP \(@limit\)/);
  assert.match(select, /FROM dbo\.Doctors d/);
  assert.match(select, /LIKE @pattern ESCAPE/);
  assert.doesNotMatch(select, /\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|EXEC|EXECUTE)\b/);
  assert.doesNotMatch(select, /(Email|Mobile|Phone|ContactNumber|Password|Notes)\b/);
  const byId = templateLiteral(doctorRepoSource, "DOCTOR_BY_ID_SELECT");
  assert.match(byId, /WHERE d\.ID = @doctorId/);
  assert.doesNotMatch(byId, /\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER)\b/);
});

test("doctor search terms are normalized before they reach ShanScheduler", () => {
  assert.equal(normalizeSchedulerDoctorQuery("  ariel   abad  "), "ariel abad");
  assert.equal(normalizeSchedulerDoctorQuery("a"), null);
  assert.equal(normalizeSchedulerDoctorQuery(`${"x".repeat(61)}`), null);
  assert.equal(SCHEDULER_DOCTOR_SEARCH_LIMIT, 50);
  assert.match(doctorRepoSource, /likeContains\(term\)/);
  assert.match(doctorRepoSource, /Math\.min\(Math\.max\(/);
});

test("one ShanScheduler doctor cannot be claimed by two portal logins", () => {
  assert.match(usersRoute, /async function schedulerDoctorLinkProblem\(/);
  assert.equal(usersRoute.match(/await schedulerDoctorLinkProblem\(/g)?.length, 2);
  const guard = section(usersRoute, "async function schedulerDoctorLinkProblem(");
  assert.match(guard, /schedulerDoctorIdColumnExists\(\)/);
  assert.match(guard, /findSchedulerDoctorOwners\(\[doctorId\]\)/);
  assert.match(guard, /status: 409/);
  assert.match(usersRepoSource, /WHERE role = 'physician' AND is_active = 1/);
  const createUser = section(usersRoute, 'router.post("/users"');
  assert.ok(
    createUser.indexOf("schedulerDoctorLinkProblem(") < createUser.indexOf("insertUser("),
    "the duplicate link must be rejected before any account is created",
  );
});

test("the picker tells the admin what it found, what it did not, and why", () => {
  assert.match(adminApi, /`\/api\/admin\/scheduler-doctors\?\$\{params\.toString\(\)\}`/);
  assert.match(picker, /searchSchedulerDoctors\(trimmed\)/);
  assert.match(picker, /lookupSchedulerDoctor\(doctorId\)/);
  assert.match(picker, /DEBOUNCE_MS = 350/);
  assert.match(picker, /Searching ShanScheduler…/);
  assert.match(picker, /has no doctor matching/);
  assert.match(picker, /ShanScheduler could not be searched right now/);
  assert.match(picker, /unlink that account first/);
  assert.match(picker, /stay unlinked and still use the Doctor Portal/);
  assert.match(picker, /onChange\(""\)/);
  assert.doesNotMatch(picker, /dangerouslySetInnerHTML/);
});

test("every live booking for the doctor is returned, including several on one date", () => {
  const builder = section(clinicRepoSource, "function buildDoctorClinicSelect");
  const body = builder.slice(0, builder.indexOf("function mapDoctorClinicRow"));
  // ShanScheduler owns the status vocabulary, so voided rows are excluded
  // instead of known rows being whitelisted.
  assert.match(body, /ISNULL\(LOWER\(LTRIM\(RTRIM\(a\.Status\)\)\), N''\) NOT IN/);
  assert.doesNotMatch(body, /DESK_APPOINTMENT_STATUSES\.map/);
  assert.match(
    clinicRepoSource,
    /DOCTOR_CLINIC_EXCLUDED_STATUSES = \[[^\]]*"cancelled"[^\]]*"no_show"[^\]]*\]/,
  );
  // One row per booking: nothing groups, collapses or dedupes the result set.
  assert.doesNotMatch(body, /\b(GROUP BY|DISTINCT|ROW_NUMBER)\b/);
  assert.match(body, /ORDER BY a\.AppointmentDate ASC, a\.AppointmentTime ASC, a\.AppointmentReference ASC/);
  assert.match(section(physicianRoute, '"/physician/appointments"'), /appointments: lookup\.rows\.map\(\(row\) =>/);
});

test("the doctor queue refreshes itself instead of waiting for a page reload", () => {
  assert.match(doctorLib, /export const DOCTOR_APPOINTMENTS_POLL_INTERVAL_MS = 20_000;/);
  for (const [source, name] of [
    [overviewSource, "physician overview"],
    [appointmentsPage, "physician appointments"],
  ] as const) {
    const blocks = source.split('queryKey: ["doctor-appointments"').slice(1);
    assert.ok(blocks.length > 0, `${name} must load the clinic queue`);
    for (const block of blocks) {
      const options = block.slice(0, block.indexOf("});"));
      assert.match(options, /refetchInterval: DOCTOR_APPOINTMENTS_POLL_INTERVAL_MS/);
      assert.match(options, /refetchOnWindowFocus: true/);
    }
  }
});

test("calendar days holding any booking are greened, not only dotted", () => {
  const grid = section(appointmentsPage, "monthCells.map((cell) =>");
  const beforeAria = grid.slice(0, grid.indexOf("aria-label="));
  assert.match(beforeAria, /hasAppt \|\| cell\.isToday/);
  assert.match(beforeAria, /bg-\[hsl\(var\(--doc-green-soft\)\)\] text-\[hsl\(var\(--doc-green\)\)\]/);
  // The selected day keeps solid green so the highlight never loses its meaning.
  assert.match(beforeAria, /selected\s*\?\s*"bg-\[hsl\(var\(--doc-green\)\)\] text-white shadow-sm"/);
  assert.match(grid, /h-1\.5 w-1\.5 rounded-full/);
  // Marking comes from the whole loaded window, so other months' bookings count too.
  assert.match(appointmentsPage, /datesWithAppointments\(appointments\)/);
  const marked = datesWithAppointments([
    { date: "2026-11-09" },
    { date: "2026-11-09" },
    { date: "2026-11-12" },
    { date: "" },
  ] as never);
  assert.deepEqual([...marked], ["2026-11-09", "2026-11-12"]);
});
