import {
  appointmentServesRepo,
  schedulerAppointmentsRepo,
  type AppointmentServeRow,
  type SchedulerGetResultAppointment,
} from "@workspace/db";
import { loadAppointmentServeRecords, servedAppointmentKey, shiftHospitalDate } from "./appointment-serve";
import { logger } from "./logger";
import { hospitalTodayIso } from "./portal-appointments";

/**
 * The Get Result Appointments page: every Get Result booking ShanScheduler holds
 * for the staff member's department in a date range, annotated with what the
 * Portal did about it.
 *
 * Two databases are involved and they are never joined — ACEPortal_Reader only
 * holds SELECT rights on ShanScheduler, so the appointment rows and the Portal
 * handover rows are matched here in Node on (exam, appointment id).
 */

export const HISTORY_DEFAULT_DAYS = 30;
const MAX_PAGE_SIZE = 100;

export type GetResultAppointmentStatus = "scheduled" | "for_release" | "released";

export type GetResultAppointmentRow = {
  key: string;
  appointmentReference: string;
  patientName: string;
  patientId: string | null;
  /** Result category key when the desk released a result, else "". */
  requestType: string;
  /** ShanScheduler department name, used to label a booking with no result yet. */
  department: string | null;
  /** When the result was handed over; null while the booking is still open. */
  dateReleased: string | null;
  /** Booking date/time from ShanScheduler, shown when nothing is released yet. */
  appointmentDate: string | null;
  status: GetResultAppointmentStatus;
  resultId: number | null;
  servedBy: string | null;
};

export type GetResultAppointmentsFilters = {
  departmentName: string | null;
  departmentCode: string | null;
  from?: string | null;
  to?: string | null;
  search?: string | null;
  requestType?: string | null;
  status?: string | null;
  page?: number;
  pageSize?: number;
};

export type GetResultAppointmentsPayload = {
  status: "ok" | "unavailable" | "unconfigured";
  from: string;
  to: string;
  page: number;
  pageSize: number;
  total: number;
  rows: GetResultAppointmentRow[];
  message?: string;
};

const UNAVAILABLE_MESSAGE = "Get Result appointments are temporarily unavailable.";

export const APPOINTMENT_SERVE_SCHEMA_MESSAGE =
  "Get Result appointment history is not installed. Run docs/migration/sql/023_result_appointment_serves.sql against ACE_ResultsPortal.";

/** ShanScheduler exam departments are named after the result families they own. */
const DEPARTMENT_REQUEST_TYPES: Record<string, string> = {
  laboratory: "laboratory",
  radiology: "radiology",
};

function normalizeDate(value: string | null | undefined, fallback: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? "")) ? String(value) : fallback;
}

export function resolveHistoryRange(input: {
  from?: string | null;
  to?: string | null;
  now?: Date;
}): { from: string; to: string } {
  const to = normalizeDate(input.to, hospitalTodayIso(input.now ?? new Date()));
  const defaultFrom = shiftHospitalDate(to, -(HISTORY_DEFAULT_DAYS - 1));
  const from = normalizeDate(input.from, defaultFrom);
  if (from <= to) return { from, to };
  return { from: defaultFrom, to };
}

export function requestTypeOfAppointment(
  appointment: SchedulerGetResultAppointment,
  serve: AppointmentServeRow | null,
): string {
  if (serve?.requestType) return serve.requestType;
  const department = String(appointment.departmentName ?? "").trim().toLowerCase();
  return DEPARTMENT_REQUEST_TYPES[department] ?? "";
}

function statusOf(serve: AppointmentServeRow | null, hasReleasedResult: boolean): GetResultAppointmentStatus {
  if (serve) return "released";
  return hasReleasedResult ? "for_release" : "scheduled";
}

function toRow(
  appointment: SchedulerGetResultAppointment,
  serve: AppointmentServeRow | null,
  hasReleasedResult: boolean,
): GetResultAppointmentRow {
  return {
    key: servedAppointmentKey("exam", appointment.id),
    appointmentReference: appointment.appointmentReference,
    patientName: appointment.patientName,
    patientId: appointment.patientHisId,
    requestType: requestTypeOfAppointment(appointment, serve),
    department: appointment.departmentName,
    dateReleased: serve?.createdAt ?? null,
    appointmentDate: appointment.createdAt,
    status: statusOf(serve, hasReleasedResult),
    resultId: serve?.resultId ?? null,
    servedBy: serve?.servedByName ?? null,
  };
}

/** Newest handover first; open bookings sit on their own booking date. */
function effectiveDate(row: GetResultAppointmentRow): string {
  return row.dateReleased ?? row.appointmentDate ?? "";
}

function matchesSearch(row: GetResultAppointmentRow, needle: string): boolean {
  if (!needle) return true;
  return (
    row.patientName.toLowerCase().includes(needle) ||
    row.appointmentReference.toLowerCase().includes(needle) ||
    (row.patientId ?? "").toLowerCase().includes(needle)
  );
}

function matchesType(row: GetResultAppointmentRow, requestType: string): boolean {
  if (!requestType) return true;
  if (requestType === "other") return !row.requestType;
  return row.requestType === requestType;
}

async function collectRows(
  filters: GetResultAppointmentsFilters,
  range: { from: string; to: string },
): Promise<GetResultAppointmentRow[] | null> {
  const lookup = await schedulerAppointmentsRepo.findGetResultAppointmentsInRange({
    departmentName: filters.departmentName,
    fromDate: range.from,
    // A booking can be released after the range ends, so read handovers a week wider.
    toDate: shiftHospitalDate(range.to, 7),
  });
  if (!lookup.ok) return null;

  const serves = await loadAppointmentServeRecords(
    range.from,
    shiftHospitalDate(range.to, 7),
    filters.departmentCode,
  );
  const serveByKey = new Map(
    serves.map((serve) => [servedAppointmentKey(serve.appointmentKind, serve.appointmentId), serve]),
  );

  const pendingHisIds = lookup.rows
    .filter((row) => !serveByKey.has(servedAppointmentKey("exam", row.id)))
    .map((row) => row.patientHisId)
    .filter((hisId): hisId is string => Boolean(hisId));

  let releasedHisIds = new Set<string>();
  if (pendingHisIds.length > 0) {
    try {
      releasedHisIds = await appointmentServesRepo.listHisIdsWithReleasedResult(pendingHisIds);
    } catch (err) {
      // Only the "For Release" hint depends on this; never fail the page for it.
      logger.warn({ err }, "Released-result hint unavailable for Get Result appointments");
    }
  }

  return lookup.rows.map((appointment) =>
    toRow(
      appointment,
      serveByKey.get(servedAppointmentKey("exam", appointment.id)) ?? null,
      Boolean(appointment.patientHisId && releasedHisIds.has(appointment.patientHisId)),
    ),
  );
}

function applyFilters(
  rows: GetResultAppointmentRow[],
  filters: GetResultAppointmentsFilters,
): GetResultAppointmentRow[] {
  const needle = String(filters.search ?? "").trim().toLowerCase();
  const requestType = String(filters.requestType ?? "").trim().toLowerCase();
  const status = String(filters.status ?? "").trim().toLowerCase();
  return rows.filter(
    (row) =>
      matchesSearch(row, needle) &&
      matchesType(row, requestType) &&
      (!status || status === "all" || row.status === status),
  );
}

export function normalizePaging(input: {
  page?: number;
  pageSize?: number;
}): { page: number; pageSize: number } {
  const page = Math.max(1, Math.floor(Number(input.page ?? 1)) || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Math.floor(Number(input.pageSize ?? 20)) || 20),
  );
  return { page, pageSize };
}

export async function buildGetResultAppointmentsPayload(
  filters: GetResultAppointmentsFilters,
  now = new Date(),
): Promise<GetResultAppointmentsPayload> {
  const range = resolveHistoryRange({ from: filters.from, to: filters.to, now });
  const { page, pageSize } = normalizePaging(filters);
  const base = { from: range.from, to: range.to, page, pageSize };

  const collected = await collectRows(filters, range).catch(() => null);
  if (collected === null) {
    return { status: "unavailable", ...base, total: 0, rows: [], message: UNAVAILABLE_MESSAGE };
  }

  const filtered = applyFilters(collected, filters).sort((a, b) =>
    effectiveDate(b).localeCompare(effectiveDate(a)),
  );
  const start = (page - 1) * pageSize;

  return {
    status: "ok",
    ...base,
    total: filtered.length,
    rows: filtered.slice(start, start + pageSize),
  };
}

const CSV_HEADERS = [
  "Patient Name",
  "Patient ID",
  "Type of Get Result Request",
  "Date Released",
  "Appointment Reference",
  "Status",
];

/** Mirrors the labels the appointments page shows, so the export reads like the screen. */
const REQUEST_TYPE_LABELS: Record<string, string> = {
  laboratory: "Laboratory",
  radiology: "Radiology",
  ultrasound: "Ultrasound",
  ct_scan: "CT Scan",
  mri: "MRI",
  ecg: "ECG",
  echo_2d: "Echo",
  rehabilitation: "Rehabilitation",
  other: "Other",
};

const CSV_STATUS_LABELS: Record<GetResultAppointmentStatus, string> = {
  scheduled: "Scheduled",
  for_release: "For Release",
  released: "Released",
};

function requestTypeLabelOf(row: GetResultAppointmentRow): string {
  const known = REQUEST_TYPE_LABELS[row.requestType.toLowerCase()];
  if (known) return `${known} Result`;
  const department = String(row.department ?? "").trim();
  return department ? `${department} Result` : "Result";
}

function csvCell(value: string): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Full filtered range as CSV — the Export button, never the current page only. */
export async function buildGetResultAppointmentsCsv(
  filters: GetResultAppointmentsFilters,
  now = new Date(),
): Promise<string | null> {
  const range = resolveHistoryRange({ from: filters.from, to: filters.to, now });
  const collected = await collectRows(filters, range).catch(() => null);
  if (collected === null) return null;

  const rows = applyFilters(collected, filters).sort((a, b) =>
    effectiveDate(b).localeCompare(effectiveDate(a)),
  );
  const lines = [CSV_HEADERS.join(",")];
  for (const row of rows) {
    lines.push(
      [
        csvCell(row.patientName),
        csvCell(row.patientId ?? ""),
        csvCell(requestTypeLabelOf(row)),
        csvCell(row.dateReleased ?? ""),
        csvCell(row.appointmentReference),
        csvCell(CSV_STATUS_LABELS[row.status]),
      ].join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
