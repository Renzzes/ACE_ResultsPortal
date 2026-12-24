/**
 * Patient-portal Appointments page, FAQs page, and booking delegated to the ShanScheduler HTTP API.
 * Source-contract tests only: no live database, no DDL/DML, no HTTP.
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

const PORTAL_ROUTE = "artifacts/api-server/src/routes/portal.ts";
const SCHEDULER_CLIENT = "artifacts/api-server/src/lib/scheduler-api.ts";
const APPOINTMENT_REPO = "lib/db/src/repos/scheduler-appointments.ts";
const SPEC = "lib/api-spec/openapi.yaml";
const CLIENT = "artifacts/ace-results-portal/src/lib/admin-api.ts";
const APPOINTMENTS_PAGE = "artifacts/ace-results-portal/src/pages/portal/appointments.tsx";
const FAQS_PAGE = "artifacts/ace-results-portal/src/pages/portal/faqs.tsx";
const APP = "artifacts/ace-results-portal/src/App.tsx";
const LAYOUT = "artifacts/ace-results-portal/src/components/layout/patient-layout.tsx";

test("the FAQs page exists, is routed, and is in the navbar", () => {
  const page = read(FAQS_PAGE);
  assert.match(page, /export default function PortalFaqsPage/);
  assert.match(page, /<PatientLayout title="FAQs" chromeless>/);
  assert.match(page, /fetchPortalFaqs/);
  assert.match(page, /queryKey: \["portal-faqs"\]/);
  assert.match(page, /Search questions/);
  assert.match(page, /onClick=\{\(\) => setOpen\(faq\)\}/, "the answer opens in a dialog");
  assert.match(page, /<Dialog open=\{open != null\}/);
  assert.match(page, /No FAQs published yet/);

  const app = read(APP);
  assert.match(app, /import PortalFaqsPage from "@\/pages\/portal\/faqs";/);
  assert.match(app, /<Route path="\/portal\/faqs" component=\{PortalFaqsPage\} \/>/);

  const nav = read(LAYOUT);
  assert.match(nav, /href: "\/portal\/faqs", label: "FAQs", icon: MessagesSquare, group: 2/);
});

test("the Appointments nav item points at the new page and Care History stays reachable", () => {
  const nav = read(LAYOUT);
  assert.match(nav, /href: "\/portal\/appointments", label: "Appointments", icon: CalendarDays, group: 1/);
  assert.equal(
    nav.includes('{ href: "/portal/history", label: "Appointments"'),
    false,
    "the Appointments label no longer points at care history",
  );
  assert.match(nav, /setLocation\("\/portal\/history"\)/, "Care History remains in the account menu");

  const app = read(APP);
  assert.match(app, /<Route path="\/portal\/appointments" component=\{PortalAppointmentsPage\} \/>/);
});

test("the appointments page mirrors the approved layout and reuses the existing read logic", () => {
  const page = read(APPOINTMENTS_PAGE);
  assert.match(page, /export default function PortalAppointmentsPage/);
  assert.match(page, /Your Appointments/);
  assert.match(page, /View, manage, and schedule your hospital appointments\./);
  assert.match(page, /Book Appointment/);
  assert.match(page, /Upcoming Appointments/);
  assert.match(page, /Past Appointments/);
  assert.match(page, /Cancelled Appointments/);
  assert.match(page, /Quick Actions/);
  assert.match(page, /Appointment Notes/);
  assert.match(page, /Please arrive at least 15 minutes before your scheduled time\./);
  assert.match(page, /Bring a valid ID and any relevant medical documents/);
  assert.match(page, /at least 4 hours before your appointment\./);
  assert.match(page, /No other upcoming appointments/);
  assert.match(page, /Book Another Appointment/);
  assert.match(page, /View Details/);
  assert.match(page, /Cancel Appointment/);

  assert.match(page, /fetchPortalAppointments/, "the page reads the same scheduler-backed data");
  assert.match(page, /queryKey: \["portal-appointments"\]/);
  assert.match(page, /ACE Medical Center – Cebu/);
  assert.match(page, /Outpatient Department \(OPD\)/);
});

test("booking is delegated to the scheduler API and the Portal never writes ShanScheduler SQL", () => {
  const client = read(SCHEDULER_CLIENT);
  assert.equal(
    /\b(INSERT INTO|UPDATE\s+Appointments|DELETE FROM|MERGE INTO|EXEC|sp_executesql)\b/i.test(client),
    false,
    "no direct write to ShanScheduler",
  );
  assert.equal(client.includes("mssql"), false, "the booking path is HTTP, not the database pool");
  assert.equal(client.includes("scheduler-pool"), false);

  assert.match(client, /const DEFAULT_BASE_URL = "http:\/\/127\.0\.0\.1:3002";/);
  assert.match(client, /optionalEnv\("SCHEDULER_API_BASE_URL"\)/);
  assert.match(client, /`\/api\/doctors\/\$\{encodeURIComponent\(doctorId\)\}\/bookable-dates/);
  assert.match(client, /"\/api\/his\/patients\/select"/);
  assert.match(client, /\/api\/his\/patients\/search\?q=/);
  assert.match(client, /"\/api\/appointments",\s*\{/);
  assert.match(client, /"\/api\/appointments\/cancel"/);
  assert.match(client, /patientType: "returning"/, "the scheduler resolves PatientHisId from its own proof");
  assert.match(client, /hisVerificationToken: token\.data/);
  assert.equal(client.includes("patientHisId: input.patientHisId,") && client.includes("body: { patientHisId"), false);

  // ShanScheduler answers with lower-case keys; reading AppointmentReference made a committed booking
  // look like a failed one, so the parse and the longer booking timeout are part of the contract.
  assert.match(client, /textOf\(appointment\?\.reference\)/);
  assert.match(client, /BOOKING_TIMEOUT_MS = 20_000/);
  assert.match(client, /timeoutMs: integerEnv\("SCHEDULER_BOOKING_TIMEOUT_MS", BOOKING_TIMEOUT_MS\)/);
  assert.match(client, /body: \{ reference, reason \}/, "the patient's cancellation reason reaches the clinic");
});

test("the portal booking routes are session-scoped and rate limited", () => {
  const route = read(PORTAL_ROUTE);
  for (const [pathName, verb] of [
    ["/portal/appointments", "get"],
    ["/portal/appointments", "post"],
    ["/portal/appointments/doctors", "get"],
    ["/portal/appointments/availability", "get"],
    ["/portal/appointments/cancel", "post"],
  ] as const) {
    const call = route.match(new RegExp(`router\\.${verb}\\("${pathName}"[^\\n]*`, "g")) ?? [];
    assert.ok(call.length >= 1, `${verb.toUpperCase()} ${pathName} exists`);
    for (const one of call) {
      assert.match(one, /requirePortalAuth/);
    }
  }

  const booking = route.slice(route.indexOf('router.post("/portal/appointments"'));
  assert.match(booking.slice(0, 400), /appointmentWriteLimiter/);
  assert.match(booking, /resolvePortalProfilePatient\(Number\(req\.portalUser!\.patientId\)\)/);
  assert.match(booking, /firstName: patient\.firstName,/);
  assert.match(booking, /contactNumber: mobile\.slice\(0, 50\),/);
  for (const forbidden of [
    "req.body?.patientFirstName",
    "req.body?.patientLastName",
    "req.body?.patientEmail",
    "req.body?.patientHisId",
  ]) {
    assert.equal(booking.includes(forbidden), false, `${forbidden} must never be trusted`);
  }
  assert.match(booking, /reason: "HIS_ID_MISSING"/);
  assert.match(booking, /reason: "EMAIL_REQUIRED"/);
});

test("a patient may cancel their own upcoming appointment, with a reason", () => {
  const route = read(PORTAL_ROUTE);
  const start = route.indexOf('router.post("/portal/appointments/cancel"');
  const cancel = route.slice(start, start + 6_000);
  assert.match(cancel, /appointmentWriteLimiter/);
  assert.match(cancel, /findPatientAppointmentLists\(/, "ownership is proven from this patient's rows");
  assert.match(cancel, /That appointment is not on your record\./);
  assert.match(cancel, /row\.appointmentReference\.toUpperCase\(\) === reference/);

  // The reason is what the clinic acts on, so it is mandatory and bounded the same way the dialog bounds it.
  assert.match(route, /const CANCEL_REASON_MIN_LEN = 3;/);
  assert.match(route, /const CANCEL_REASON_MAX_LEN = 500;/);
  assert.match(cancel, /reason\.length < CANCEL_REASON_MIN_LEN \|\| reason\.length > CANCEL_REASON_MAX_LEN/);
  assert.match(cancel, /reason: "REASON_REQUIRED"/);
  assert.match(cancel, /cancelSchedulerAppointment\(reference, reason\)/);

  // Confirmed visits are cancellable by the patient; a recorded visit (completed, no-show, past) is not.
  assert.match(route, /const PATIENT_CANCELLABLE_STATUSES = \["pending", "confirmed"\];/);
  assert.match(cancel, /PATIENT_CANCELLABLE_STATUSES\.includes\(status\)/);
  assert.match(cancel, /reason: "NOT_CANCELLABLE"/);
  assert.match(cancel, /mine\.appointmentDate < hospitalTodayIso\(\)/);
  assert.match(cancel, /is already cancelled\./, "a second cancel reports the state instead of failing");

  // A cancel that timed out may still have committed, exactly like a booking that timed out.
  assert.match(cancel, /const after = await schedulerAppointmentsRepo\.findPatientAppointmentLists\(/);
  assert.match(cancel, /after\.cancelled\.some\(\(row\) => row\.appointmentReference\.toUpperCase\(\) === reference\)/);
});

test("the appointment list read stays a bounded SELECT that keeps cancelled rows", () => {
  const repo = read(APPOINTMENT_REPO);
  const block = repo.slice(repo.indexOf("export async function findPatientAppointmentLists"));
  const body = block.slice(0, block.indexOf("export async function checkSchedulerSchemaReady"));

  assert.match(body, /assertReadOnlySelect\(statement\)/);
  assert.match(body, /DATEADD\(MONTH, -13, @hospitalToday\)/, "bounded window instead of an unbounded scan");
  assert.match(body, /CANCELLED_APPOINTMENT_STATUSES as readonly string\[\]\)\.includes\(status\)/);
  assert.match(body, /ACTIVE_APPOINTMENT_STATUSES as readonly string\[\]\)\.includes\(status\) && isFuture/);
  assert.equal(/INSERT|UPDATE|DELETE|EXEC/.test(body), false, "read-only");
  assert.match(repo, /export const CANCELLED_APPOINTMENT_STATUSES = \[/);
});

test("openapi documents the appointment routes with portalBearer", () => {
  const spec = read(SPEC);
  for (const p of [
    "/portal/appointments",
    "/portal/appointments/doctors",
    "/portal/appointments/availability",
    "/portal/appointments/cancel",
  ]) {
    assert.match(spec, new RegExp(`^  ${p.replace(/[{}]/g, (m) => `\\${m}`)}:`, "m"), `${p} is documented`);
  }
  assert.match(spec, /PortalAppointmentLists:/);
  assert.match(spec, /SchedulerDoctorOption:/);
  assert.match(spec, /BookableDate:/);
  assert.match(spec, /required: \[status, bookingEnabled, upcoming, past, cancelled\]/);

  const booking = spec.slice(spec.indexOf("  /portal/appointments:"));
  assert.match(booking.slice(0, 4000), /portalBearer/);
});

test("the SPA client exposes the appointment routes", () => {
  const client = read(CLIENT);
  for (const fn of [
    "fetchPortalAppointments",
    "fetchPortalBookingDoctors",
    "fetchPortalBookingDates",
    "createPortalAppointment",
    "cancelPortalAppointment",
  ]) {
    assert.match(client, new RegExp(`export function ${fn}\\(`), `${fn} exists`);
  }
  assert.match(client, /export type PortalAppointmentLists = \{/);
  assert.match(client, /customFetch<PortalAppointmentLists>\("\/api\/portal\/appointments"\)/);
  assert.match(client, /export function cancelPortalAppointment\(reference: string, reason: string\)/);
  assert.match(client, /body: JSON\.stringify\(\{ reference, reason \}\)/);
  assert.match(client, /notified\?: number;/, "the read reports bell entries it just wrote");
});

test("the appointments page settles on its own and never shows a stale time", () => {
  const page = read(APPOINTMENTS_PAGE);

  // No push channel crosses the ShanScheduler boundary, so the list polls: often while undecided.
  assert.match(page, /const APPOINTMENT_POLL_PENDING_MS = 10_000;/);
  assert.match(page, /const APPOINTMENT_POLL_SETTLED_MS = 60_000;/);
  assert.match(page, /refetchInterval: \(query\) =>/);
  assert.match(page, /refetchIntervalInBackground: false/);
  assert.match(page, /queryKey: \["portal-notifications-unread"\]/, "a confirmation lands in the bell immediately");

  // The clinic may confirm without assigning a time; the card must then say Confirmed, not "to be confirmed".
  assert.match(page, /if \(status === "confirmed"\) return \{ label: "Confirmed", tone: "green" as const \};/);
  assert.match(
    page,
    /formatTime\(appt\.time\) \?\? \(isPending\(appt\) \? "Time to be confirmed by the clinic" : "Confirmed"\)/,
  );
  assert.match(page, /\{timeLabel\(appt\)\}/);

  // A dialog left open across a poll must show the row the clinic has now, so it is re-resolved by reference.
  assert.match(page, /const liveDetails = useMemo\(\(\) => \{/);
  assert.match(
    page,
    /\[\.\.\.lists\.upcoming, \.\.\.lists\.past, \.\.\.lists\.cancelled\]\.find\(\s*\(appt\) => appt\.reference === details\.reference,/,
  );
  assert.match(page, /<AppointmentDetailsDialog\s+appt=\{liveDetails\}/);
  assert.equal(
    /<AppointmentDetailsDialog\s*\n?\s*appt=\{details\}/.test(page),
    false,
    "the details dialog must not freeze the clicked snapshot",
  );
  assert.match(page, /<DetailRow label="Time" value=\{timeLabel\(appt\)\} \/>/);

  // Every upcoming card can be cancelled, and the reason is required before the mutation runs.
  assert.match(page, /showCancel=\{tab === "upcoming"\}/);
  assert.match(page, /const CANCEL_REASON_MIN_LEN = 3;/);
  assert.match(page, /const CANCEL_REASON_MAX_LEN = 500;/);
  assert.match(page, /function CancelDialog/);
  assert.match(page, /Reason for cancellation/);
  assert.match(page, /id="cancel-reason"/);
  assert.match(page, /const canSubmit = reason\.trim\(\)\.length >= CANCEL_REASON_MIN_LEN && !cancelMutation\.isPending;/);
  assert.match(page, /cancelPortalAppointment\(target!\.reference, reason\.trim\(\)\)/);
});

test("a booking or cancellation is confirmed by a toast that removes itself", () => {
  const page = read(APPOINTMENTS_PAGE);

  // The corner toast is the house pattern (App.tsx mounts <Toaster />); it dismisses on its own, so the
  // page body never keeps a green banner naming an appointment the patient already dealt with.
  assert.match(page, /import \{ useToast \} from "@\/hooks\/use-toast";/);
  assert.match(page, /const \{ toast \} = useToast\(\);/);
  assert.match(page, /const TOAST_DISMISS_MS = 5_000;/);
  assert.match(page, /title: reference \? `Request \$\{reference\} sent` : "Request sent"/);
  assert.match(page, /title: `Appointment \$\{appt\.reference\} cancelled`/);
  assert.match(page, /description: "The clinic has your reason\.",\s*\n\s*duration: TOAST_DISMISS_MS,/);

  assert.equal(page.includes("setNotice"), false, "no page-body banner is left to go stale");
  assert.equal(page.includes("{notice}"), false);
});
