/**
 * Get Result appointments: the desk hands a result over, the booking leaves the
 * queue and appears on the Get Result Appointments page.
 *
 * ShanScheduler is only ever SELECTed; the handover itself is recorded in
 * ACE_ResultsPortal. Source-text + pure-function assertions only, no database.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { SchedulerGetResultAppointment } from "@workspace/db";
import {
  normalizePaging,
  requestTypeOfAppointment,
  resolveHistoryRange,
} from "../../artifacts/api-server/src/lib/get-result-appointments.js";
import { servedAppointmentKey, shiftHospitalDate } from "../../artifacts/api-server/src/lib/appointment-serve.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const MIGRATION = "docs/migration/sql/023_result_appointment_serves.sql";
const serveRepoSource = read("lib/db/src/repos/appointment-serves.ts");
const schedulerRepoSource = read("lib/db/src/repos/scheduler-appointments.ts");
const serveLibSource = read("artifacts/api-server/src/lib/appointment-serve.ts");
const deskLibSource = read("artifacts/api-server/src/lib/desk-appointments.ts");
const resultsRouteSource = read("artifacts/api-server/src/routes/results.ts");
const routeSource = read("artifacts/api-server/src/routes/dashboard.ts");
const panelSource = read("artifacts/ace-results-portal/src/components/staff/dashboard-desk.tsx");
const pageSource = read("artifacts/ace-results-portal/src/pages/staff/get-result-appointments.tsx");
const appSource = read("artifacts/ace-results-portal/src/App.tsx");
const apiSource = read("artifacts/ace-results-portal/src/lib/staff-dashboard-api.ts");
const specSource = read("lib/api-spec/openapi.yaml");

function getResultSetSection(): string {
  const start = schedulerRepoSource.indexOf("export const GET_RESULT_PURPOSE");
  assert.notEqual(start, -1, "Get Result repo section is missing");
  return schedulerRepoSource.slice(start);
}

function appointment(
  overrides: Partial<SchedulerGetResultAppointment> = {},
): SchedulerGetResultAppointment {
  return {
    id: "EXM9",
    appointmentReference: "GR-0007",
    status: "confirmed",
    patientName: "QUINAN, EMMANUEL MARK AURELIO",
    patientHisId: "14651",
    departmentName: "Laboratory",
    createdAt: "2026-10-29 09:40:00",
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Migration                                                                   */

test("023 migration is manual, guarded and idempotent", () => {
  assert.ok(fs.existsSync(path.join(repoRoot, MIGRATION)), "023 migration is missing");
  const sql = read(MIGRATION);
  assert.match(sql, /MANUAL EXECUTION ONLY/);
  assert.match(sql, /DO NOT execute against ShanScheduler/);
  assert.match(sql, /DO NOT execute against LiveDB_ACE/);
  assert.match(sql, /USE \[ACE_ResultsPortal\];/);
  assert.match(sql, /IF DB_NAME\(\) <> N'ACE_ResultsPortal'/);
  assert.match(sql, /THROW 50001/);
  assert.match(sql, /THROW 50002/);
  assert.match(sql, /IF OBJECT_ID\(N'dbo\.result_appointment_serves', N'U'\) IS NULL/);
  assert.match(sql, /Rollback \(manual\)/);
});

test("serve table keys on the ShanScheduler appointment and stores its own display copy", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /CONSTRAINT UQ_result_appointment_serves_appointment\s+UNIQUE \(appointment_kind, appointment_id\)/);
  assert.match(sql, /appointment_reference NVARCHAR\(64\) NOT NULL/);
  assert.match(sql, /patient_name NVARCHAR\(200\) NOT NULL/);
  assert.match(sql, /request_type NVARCHAR\(32\) NOT NULL/);
  assert.match(sql, /CONSTRAINT CK_result_appointment_serves_action CHECK \(action IN \(N'download', N'print'\)\)/);
  assert.match(sql, /CONSTRAINT FK_result_appointment_serves_result REFERENCES dbo\.results\(id\)/);
  assert.match(sql, /CONSTRAINT FK_result_appointment_serves_user REFERENCES dbo\.users\(id\)/);
  // ShanScheduler lives in another database: the DDL may describe it, but no
  // statement reads, joins or constraints against it.
  assert.doesNotMatch(sql, /ShanScheduler\.dbo\.|\[ShanScheduler\]\./);
  assert.doesNotMatch(sql.replace(/\/\*[\s\S]*?\*\//g, ""), /ExaminationAppointments/);
});

/* -------------------------------------------------------------------------- */
/* Portal-side serve repository                                                */

test("serve insert is idempotent on the appointment key", () => {
  assert.match(serveRepoSource, /WHERE NOT EXISTS/);
  assert.match(serveRepoSource, /s\.appointment_kind = v\.kind AND s\.appointment_id = v\.appointment_id/);
  assert.match(serveRepoSource, /OUTPUT INSERTED\.id AS id/);
});

test("every value reaching the serve table is bound, never interpolated", () => {
  assert.match(serveRepoSource, /\.input\("appointmentId", sql\.NVarChar\(64\), appointmentId\)/);
  assert.match(serveRepoSource, /\.input\("patientName", sql\.NVarChar\(200\), truncate\(input\.patientName, 200\)\)/);
  assert.match(serveRepoSource, /\.input\("ipAddress", sql\.NVarChar\(64\), truncate\(input\.ipAddress, 64\)/);
  const released = serveRepoSource.slice(serveRepoSource.indexOf("listHisIdsWithReleasedResult"));
  assert.match(released, /req\.input\(name, sql\.NVarChar\(64\), id\)/);
  assert.match(released, /p\.patient_his_id IN \(\$\{params\.join\(", "\)\}\)/);
  // Only generated parameter names may reach the IN list.
  assert.doesNotMatch(released, /IN \(\$\{ids/);
});

test("released-result hint reads the Portal database only and never writes", () => {
  const released = serveRepoSource.slice(serveRepoSource.indexOf("listHisIdsWithReleasedResult"));
  assert.match(released, /SELECT DISTINCT/);
  assert.match(released, /LOWER\(LTRIM\(RTRIM\(r\.status\)\)\) = N'released'/);
  assert.doesNotMatch(released, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|EXEC)\b/i);
});

/* -------------------------------------------------------------------------- */
/* ShanScheduler reads                                                         */

test("Get Result scheduler queries stay SELECT-only and purpose-bound", () => {
  const section = getResultSetSection();
  assert.match(section, /assertReadOnlySelect\(selectSql\)/);
  assert.match(section, /\.input\("purpose", sql\.NVarChar\(32\), GET_RESULT_PURPOSE\)/);
  assert.match(section, /LOWER\(LTRIM\(RTRIM\(e\.Purpose\)\)\) = @purpose/);
  assert.match(section, /CONVERT\(date, e\.CreatedAt\) BETWEEN @fromDate AND @toDate/);
  assert.match(section, /SELECT TOP \(2000\)/);
  assert.doesNotMatch(section, /\b(INSERT INTO|UPDATE \w+ SET|DELETE FROM|DROP|TRUNCATE|ALTER|MERGE|EXEC)\b/i);
});

test("Get Result scheduler queries never select contact details", () => {
  const section = getResultSetSection();
  assert.doesNotMatch(section, /PatientContactNumber|PatientMobile|PatientEmail|Notes/);
});

test("in-range query scopes by department with a bound name", () => {
  const section = getResultSetSection();
  assert.match(section, /@departmentName IS NULL/);
  assert.match(section, /UPPER\(LTRIM\(RTRIM\(dept\.Name\)\)\) = UPPER\(LTRIM\(RTRIM\(@departmentName\)\)\)/);
  assert.match(section, /\.input\("departmentName", sql\.NVarChar\(200\), departmentName\)/);
});

/* -------------------------------------------------------------------------- */
/* Serve-on-delivery                                                           */

test("print-ready records the handover only for a real print or download", () => {
  const handler = resultsRouteSource.slice(
    resultsRouteSource.indexOf('"/results/:id/print-ready"'),
  );
  const body = handler.slice(0, handler.indexOf("export default"));
  assert.match(body, /if \(!asPreview && req\.user!\.role !== "physician" && req\.user!\.role !== "patient"\)/);
  assert.match(body, /await recordGetResultServe\(\{/);
  assert.match(body, /action: asDownloadRequest \? "download" : "print"/);
  // A preview must never close an appointment.
  const serveCall = body.slice(body.indexOf("recordGetResultServe"));
  assert.doesNotMatch(body.slice(0, body.indexOf("recordGetResultServe")), /recordGetResultServe/);
  assert.ok(body.indexOf("if (!asPreview") < body.indexOf("recordGetResultServe"));
  assert.match(serveCall, /category: result\.category/);
});

test("serve recording is best-effort and cannot fail the handover", () => {
  assert.match(serveLibSource, /catch \(err\) \{\s*\n\s*logger\.warn\(\{ err, resultId: params\.resultId \}/);
  assert.match(serveLibSource, /return \{ served: false \};\s*\n\s*\}\s*\n\}\s*$/);
  assert.doesNotMatch(serveLibSource, /\bthrow\b/);
  // The oldest open booking wins, so an earlier unserved GR- is not skipped.
  assert.match(serveLibSource, /\.sort\(\(a, b\) => String\(a\.createdAt \?\? ""\)\.localeCompare\(String\(b\.createdAt \?\? ""\)\)\)/);
});

test("served Get Result rows leave the live desk queue", () => {
  assert.match(deskLibSource, /row\.purpose !== "get_result" \|\| !served\.has\(servedAppointmentKey\(row\.kind, row\.id\)\)/);
  assert.match(deskLibSource, /const getResults = rows\.filter\(\(row\) => row\.purpose === "get_result"\)/);
  assert.match(deskLibSource, /visible\.map\(toDeskAppointmentView\)/);
});

test("desk filter fails open when the serve table is missing", () => {
  assert.match(serveLibSource, /logger\.warn\(\{ err \}, "Get Result serve records unavailable/);
  assert.match(serveLibSource, /return \[\];/);
});

test("hospital-date arithmetic and serve keys are stable", () => {
  assert.equal(shiftHospitalDate("2026-10-29", -6), "2026-10-23");
  assert.equal(shiftHospitalDate("2026-01-03", -5), "2025-12-29");
  assert.equal(servedAppointmentKey("exam", "42"), "exam:42");
});

/* -------------------------------------------------------------------------- */
/* Appointments page payload                                                   */

test("range defaults to a rolling 30-day window and repairs a reversed range", () => {
  const now = new Date("2026-10-29T04:00:00+08:00");
  assert.deepEqual(resolveHistoryRange({ now }), { from: "2026-09-30", to: "2026-10-29" });
  assert.deepEqual(resolveHistoryRange({ from: "2026-10-01", to: "2026-10-31", now }), {
    from: "2026-10-01",
    to: "2026-10-31",
  });
  // Reversed bounds still yield a usable 30-day window ending at the newer date.
  const reversed = resolveHistoryRange({ from: "2026-12-31", to: "2026-10-31", now });
  assert.equal(reversed.to, "2026-10-31");
  assert.equal(reversed.from, "2026-10-02");
  // Junk input falls back instead of reaching SQL.
  assert.equal(
    resolveHistoryRange({ from: "1=1", to: "2026-10-31", now }).from,
    "2026-10-02",
  );
});

test("the CSV export labels rows exactly like the page", () => {
  const historyLibSource = read("artifacts/api-server/src/lib/get-result-appointments.ts");
  assert.match(historyLibSource, /csvCell\(requestTypeLabelOf\(row\)\)/);
  assert.match(historyLibSource, /csvCell\(CSV_STATUS_LABELS\[row\.status\]\)/);
  assert.doesNotMatch(historyLibSource, /csvCell\(row\.requestType \|\| "result"\)/);
  for (const label of ["Laboratory", "Radiology", "Scheduled", "For Release", "Released"]) {
    assert.ok(historyLibSource.includes(label), `${label} is missing from the export labels`);
    assert.ok(pageSource.includes(label), `${label} is missing from the page labels`);
  }
});

test("a booking is labelled by its released result, else by its department", () => {
  assert.equal(
    requestTypeOfAppointment(appointment(), {
      requestType: "radiology",
    } as never),
    "radiology",
  );
  assert.equal(requestTypeOfAppointment(appointment(), null), "laboratory");
  assert.equal(requestTypeOfAppointment(appointment({ departmentName: "Radiology" }), null), "radiology");
  assert.equal(requestTypeOfAppointment(appointment({ departmentName: "Cardiology" }), null), "");
});

test("paging is clamped so a client cannot request an unbounded page", () => {
  assert.deepEqual(normalizePaging({}), { page: 1, pageSize: 20 });
  assert.deepEqual(normalizePaging({ page: 0, pageSize: 5 }), { page: 1, pageSize: 5 });
  assert.deepEqual(normalizePaging({ page: -3, pageSize: 10_000 }), { page: 1, pageSize: 100 });
  assert.deepEqual(normalizePaging({ page: Number.NaN, pageSize: Number.NaN }), {
    page: 1,
    pageSize: 20,
  });
});

/* -------------------------------------------------------------------------- */
/* Route + authorization                                                       */

test("appointments endpoint is staff-authenticated and scoped server-side", () => {
  const handler = routeSource.slice(
    routeSource.indexOf('"/dashboard/appointments/get-result"'),
  );
  const body = handler.slice(0, handler.indexOf("router.get", 1));
  assert.match(routeSource, /router\.get\("\/dashboard\/appointments\/get-result", requireAuth/);
  assert.match(body, /resolveStaffDepartment\(role\)/);
  assert.match(body, /!resolved\.ok \|\| resolved\.kind === "not_department"/);
  assert.match(body, /appointmentServesRepo\.appointmentServeSchemaReady\(\)/);
  // The department always comes from the token, never from the request.
  assert.doesNotMatch(body, /req\.query\.department|req\.body\.department|req\.query\.departmentCode/);
  assert.match(body, /departmentName: scoped \? resolved\.department\.name : null/);
  assert.match(body, /departmentCode: scoped \? resolved\.department\.code : null/);
});

test("route is documented in OpenAPI", () => {
  assert.match(specSource, /\/dashboard\/appointments\/get-result:/);
  assert.match(specSource, /operationId: getDashboardGetResultAppointments/);
  assert.match(specSource, /enum: \[scheduled, for_release, released\]/);
});

/* -------------------------------------------------------------------------- */
/* Client                                                                      */

test("desk row shows the full patient name and a derived result type", () => {
  assert.doesNotMatch(panelSource, /truncate text-xs font-semibold text-\[hsl\(var\(--st-text\)\)\]/);
  assert.match(panelSource, /text-xs font-semibold leading-snug break-words/);
  assert.match(panelSource, /function appointmentSubtitle\(appointment: StaffDeskAppointment\): string/);
  // ShanScheduler's free-text exam type is never shown as the appointment label.
  assert.match(panelSource, /department \? `\$\{department\} Result` : "Result"/);
});

test("staff result screens draw the PDF themselves, so no browser print path exists", () => {
  const viewerSource = read("artifacts/ace-results-portal/src/components/staff/pdf-viewer.tsx");
  const previewPaneSource = read("artifacts/ace-results-portal/src/components/staff/document-preview.tsx");
  const resultDetailSource = read("artifacts/ace-results-portal/src/pages/results/detail.tsx");
  const printReadySource = read("artifacts/ace-results-portal/src/components/staff/print-ready.ts");
  const portalPkg = JSON.parse(read("artifacts/ace-results-portal/package.json")) as {
    dependencies: Record<string, string>;
  };

  // A browser-plugin embed always carries its own Print button, and clicks inside it
  // never reach the API, so no iframe may survive on the staff path.
  assert.doesNotMatch(previewPaneSource, /<iframe/);
  assert.doesNotMatch(resultDetailSource, /<iframe/);
  assert.match(
    previewPaneSource,
    /<StaffPdfViewer url=\{previewUrl\} title=\{result\.originalFileName\} onRequestPrint=\{\(\) => void handlePrint\(\)\} \/>/,
  );
  assert.match(resultDetailSource, /<StaffPdfViewer\b/);

  // pdf.js ships as a lazy chunk so the viewer costs nothing until a result is opened.
  assert.equal(portalPkg.dependencies["pdfjs-dist"], "4.10.38");
  assert.match(viewerSource, /await import\("pdfjs-dist"\)/);

  // Navigation and zoom only: the viewer can neither print nor download by itself.
  for (const control of ["Previous page", "Next page", "Zoom in", "Zoom out", "Fit to width", "Hide page list"]) {
    assert.ok(viewerSource.includes(`"${control}"`), `missing viewer control: ${control}`);
  }
  assert.doesNotMatch(viewerSource, /window\.print|openBlobForPrint|fetchPrintReadyBlob/);

  // Ctrl/Cmd+P is captured and sent to the caller's stamped-print handler.
  assert.match(viewerSource, /event\.key\.toLowerCase\(\) === "p"/);
  assert.match(viewerSource, /event\.preventDefault\(\);\s*\n\s*void onRequestPrint\(\);/);

  // The page strip measures its own content box, so its scrollbar can never cover a
  // thumbnail or the selection outline.
  assert.match(viewerSource, /strip\.clientWidth - THUMB_STRIP_PADDING - THUMB_RING \* 2/);
  assert.match(viewerSource, /scrollbarGutter: "stable"/);

  // If pdf.js cannot draw the document the viewer degrades to a toolbar-less embed.
  assert.match(printReadySource, /return `\$\{url\}#toolbar=0&navpanes=0&view=FitH`;/);
  assert.match(viewerSource, /src=\{staffPdfViewerSrc\(url\)\}/);
});

test("each desk appointment card links to the appointments page", () => {
  const start = panelSource.indexOf("{visible.map((appointment) =>");
  const card = panelSource.slice(start, panelSource.indexOf("</li>", start));
  assert.ok(start > -1 && card.length > 0, "desk card markup is missing");
  assert.match(card, /<Link\s+href="\/appointments"/);
  assert.match(card, /\{appointment\.patientName\}/);
  assert.match(card, /\{appointmentSubtitle\(appointment\)\}/);
  assert.match(card, /\{appointment\.priorityNumber\}/);
});

test("View All Appointments is a real link to the page", () => {
  assert.match(panelSource, /href="\/appointments"[\s\S]{0,200}View All Appointments/);
  assert.match(appSource, /path="\/appointments">\{\(\) => <StaffPortalRoute component=\{GetResultAppointmentsPage\} \/>/);
});

test("page renders the reference columns and applies filters on demand", () => {
  for (const heading of [
    "Patient Name",
    "Patient ID",
    "Type of Get Result Request",
    "Date Released",
    "Appointment Reference",
    "Status",
  ]) {
    assert.ok(pageSource.includes(heading), `${heading} column is missing`);
  }
  assert.match(pageSource, /fetchStaffGetResultAppointments/);
  assert.match(pageSource, /downloadGetResultAppointmentsCsv/);
  assert.match(pageSource, /const applyFilters = \(\) => \{/);
  assert.match(pageSource, /Showing \{rangeStart\} to \{rangeEnd\} of \{total\.toLocaleString\("en-US"\)\} records/);
  assert.match(apiSource, /\/api\/dashboard\/appointments\/get-result/);
});

test("page never renders a document body, only appointment metadata", () => {
  assert.doesNotMatch(pageSource, /dangerouslySetInnerHTML|iframe|originalFileName/);
});
