/**
 * Staff desk "Today's Appointments" — ShanScheduler is read and never written.
 * Source-text + pure-function assertions only; no database connection.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  deskAppointmentStage,
  toDeskAppointmentView,
} from "../../artifacts/api-server/src/lib/desk-appointments.js";
import type { SchedulerDeskAppointment } from "@workspace/db";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const repoSource = read("lib/db/src/repos/scheduler-appointments.ts");
const routeSource = read("artifacts/api-server/src/routes/dashboard.ts");
const panelSource = read("artifacts/ace-results-portal/src/components/staff/dashboard-desk.tsx");
const apiSource = read("artifacts/ace-results-portal/src/lib/staff-dashboard-api.ts");
const specSource = read("lib/api-spec/openapi.yaml");

function deskRepoSection(): string {
  const start = repoSource.indexOf("export type SchedulerDeskAppointment");
  assert.notEqual(start, -1, "desk appointment repo section is missing");
  return repoSource.slice(start);
}

function sampleDeskRow(overrides: Partial<SchedulerDeskAppointment> = {}): SchedulerDeskAppointment {
  return {
    kind: "exam",
    id: "EXM1",
    priorityNumber: "GR-0002",
    purpose: "get_result",
    status: "confirmed",
    patientName: "TANCO, KATHLYN JEAN DACALOS",
    patientHisId: "17634",
    serviceName: "X-Ray",
    departmentName: "Radiology",
    appointmentTime: null,
    createdAt: "2026-10-27 14:25:33",
    ...overrides,
  };
}

test("desk appointment SQL is SELECT-only and guarded", () => {
  const section = deskRepoSection();
  assert.match(section, /SELECT\s+'exam' AS kind/is);
  assert.match(section, /SELECT\s+'clinic' AS kind/is);
  assert.doesNotMatch(section, /\bINSERT\s+INTO\b/i);
  assert.doesNotMatch(section, /\bUPDATE\s+\w+\s+SET\b/i);
  assert.doesNotMatch(section, /\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(section, /\b(DROP|TRUNCATE|ALTER|MERGE|EXEC)\b/i);
  assert.match(section, /assertReadOnlySelect\(examSql\)/);
  assert.match(section, /assertReadOnlySelect\(clinicSql\)/);
});

test("desk appointment SQL scopes by department and filters to one date", () => {
  const section = deskRepoSection();
  assert.match(section, /ExaminationAppointments e/);
  assert.match(section, /LEFT JOIN dbo\.ExaminationDepartments dept/);
  assert.match(section, /@departmentName IS NULL/);
  assert.match(section, /UPPER\(LTRIM\(RTRIM\(dept\.Name\)\)\) = UPPER\(LTRIM\(RTRIM\(@departmentName\)\)\)/);
  assert.match(section, /CONVERT\(date, e\.CreatedAt\) = @today/);
  assert.match(section, /a\.AppointmentDate = @today/);
  // departmentName is bound, never interpolated.
  assert.doesNotMatch(section, /@departmentName\s*'\s*\+/);
  assert.match(section, /\.input\("departmentName", sql\.NVarChar\(200\), departmentName\)/);
});

test("desk appointment SQL never selects contact details", () => {
  const section = deskRepoSection();
  assert.doesNotMatch(section, /PatientContactNumber/);
  assert.doesNotMatch(section, /PatientEmail/);
  assert.doesNotMatch(section, /Notes/);
});

test("desk queue keeps only live statuses", () => {
  const section = deskRepoSection();
  assert.match(section, /DESK_APPOINTMENT_STATUSES = \[[^\]]*"pending"[^\]]*"confirmed"[^\]]*\]/);
  assert.doesNotMatch(section.slice(section.indexOf("DESK_APPOINTMENT_STATUSES"), section.indexOf("];")), /cancelled/);
});

test("scheduler statuses map onto the desk filter stages", () => {
  assert.equal(deskAppointmentStage("pending"), "scheduled");
  assert.equal(deskAppointmentStage("confirmed"), "scheduled");
  assert.equal(deskAppointmentStage("in_progress"), "in_progress");
  assert.equal(deskAppointmentStage("completed"), "completed");
});

test("desk view exposes name, Patient ID and priority number", () => {
  const view = toDeskAppointmentView(sampleDeskRow());
  assert.equal(view.priorityNumber, "GR-0002");
  assert.equal(view.patientId, "17634");
  assert.equal(view.patientName, "TANCO, KATHLYN JEAN DACALOS");
  assert.equal(view.stage, "scheduled");
  assert.equal(view.kind, "exam");
  assert.equal("patientContactNumber" in view, false);
});

test("unverified bookings still render with a missing Patient ID", () => {
  const view = toDeskAppointmentView(sampleDeskRow({ patientHisId: null }));
  assert.equal(view.patientId, null);
});

test("endpoint is staff-authenticated and department-scoped server-side", () => {
  assert.match(routeSource, /router\.get\("\/dashboard\/appointments", requireAuth/);
  assert.match(routeSource, /resolveStaffDepartment\(role\)/);
  assert.match(routeSource, /buildDeskAppointmentsPayload\(departmentName\)/);
  // result_scope "all" (Medical Records) is not a ShanScheduler department.
  assert.match(routeSource, /resolved\.department\.resultScope !== "all"/);
  const handler = routeSource.slice(routeSource.indexOf('"/dashboard/appointments"'));
  // The department never comes from the request.
  assert.doesNotMatch(handler.slice(0, handler.indexOf("router.get", 1)), /req\.query\.department|req\.body\.department/);
});

test("desk appointments route is not gated on the narrow dashboard-details role list", () => {
  // canViewDashboardDetails is super_admin|medical_records only. Gating this route on
  // it 403s laboratory/radiology/endoscopy staff — the departments that own the queues.
  const handler = routeSource.slice(routeSource.indexOf('"/dashboard/appointments"'));
  const body = handler.slice(0, handler.indexOf("router.get", 1));
  assert.doesNotMatch(body, /canViewDashboardDetails/);
  // Rejection still happens for non-department and unresolvable roles.
  assert.match(body, /resolved\.kind === "not_department"/);
  assert.match(body, /if \(!resolved\.ok\)/);
});

test("payload degrades without breaking the dashboard", async () => {
  const { buildDeskAppointmentsPayload } = await import(
    "../../artifacts/api-server/src/lib/desk-appointments.js"
  );
  // No SCHEDULER_DB_DATABASE in this process → unconfigured, never a throw.
  delete process.env.SCHEDULER_DB_DATABASE;
  delete process.env.SHANSCHEDULER_DB_DATABASE;
  delete process.env.SHAN_SCHEDULER_DB_DATABASE;
  const payload = await buildDeskAppointmentsPayload("Radiology");
  assert.ok(["unconfigured", "unavailable"].includes(payload.status));
  assert.deepEqual(payload.appointments, []);
  assert.equal(typeof payload.message, "string");
});

test("panel fetches the queue and renders name, Patient ID and priority", () => {
  assert.match(apiSource, /customFetch<StaffDeskAppointmentsPayload>\("\/api\/dashboard\/appointments"\)/);
  assert.match(panelSource, /fetchStaffDeskAppointments/);
  assert.match(panelSource, /queryKey: \["staff-desk-appointments"\]/);
  assert.match(panelSource, /\{appointment\.patientName\}/);
  assert.match(panelSource, /Patient ID: \{appointment\.patientId \?\? "—"\}/);
  assert.match(panelSource, /\{appointment\.priorityNumber\}/);
  assert.match(panelSource, /counts\.scheduled/);
  assert.match(panelSource, /Schedule unavailable/);
});

test("route is documented in OpenAPI", () => {
  assert.match(specSource, /\/dashboard\/appointments:/);
  assert.match(specSource, /operationId: getDashboardAppointments/);
  assert.match(specSource, /priorityNumber:/);
});
