import { schedulerRequest, schedulerSql as sql } from "../scheduler-pool";
import { isSchedulerUnavailableError, loadSchedulerDatabaseName } from "../scheduler-config";
import { getPool } from "../pool";

const FORBIDDEN_SQL = /\b(DROP|TRUNCATE|DELETE|ALTER|UPDATE|INSERT|MERGE|CREATE|EXEC|EXECUTE|sp_executesql)\b/i;

/** Contract column added by ShanScheduler team — only deterministic patient join key. */
export const PATIENT_HIS_ID_COLUMN = "PatientHisId";

export class SchedulerQueryError extends Error {
  readonly cause?: unknown;

  constructor(cause?: unknown) {
    super("SCHEDULER_DB_UNAVAILABLE");
    this.name = "SchedulerQueryError";
    this.cause = cause;
  }
}

export type SchedulerAppointmentRow = {
  id: string;
  appointmentReference: string;
  doctorId: string;
  appointmentDate: string;
  appointmentTime: string | null;
  status: string;
  reasonForVisit: string;
  doctorName: string | null;
  departmentName: string | null;
  specialtyName: string | null;
  /** ISO timestamp of the last scheduler-side change; null when the query does not select it. */
  updatedAt: string | null;
};

function assertReadOnlySelect(sqlText: string): void {
  if (!/^\s*SELECT\b/is.test(sqlText)) {
    throw new SchedulerQueryError();
  }
  if (FORBIDDEN_SQL.test(sqlText)) {
    throw new SchedulerQueryError();
  }
}

function bracketId(name: string): string {
  return `[${name.replace(/]/g, "")}]`;
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  return value.trim();
}

/**
 * Appointments column that equals ACE_ResultsPortal.patients.patient_his_id.
 * Defaults to PatientHisId (ShanScheduler contract). Optional env override for renaming only.
 * Never uses name/email/mobile/DOB/AppointmentReference.
 */
export function configuredPatientHisIdColumn(): string {
  const raw =
    optionalEnv("SCHEDULER_PATIENT_HIS_ID_COLUMN") ??
    optionalEnv("SHANSCHEDULER_PATIENT_HIS_ID_COLUMN");
  if (!raw) return PATIENT_HIS_ID_COLUMN;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) return PATIENT_HIS_ID_COLUMN;
  return raw;
}

/**
 * Preserve HIS ID characters including leading zeros. Only trim surrounding whitespace.
 */
export function normalizePatientHisIdForLookup(patientHisId: string | null | undefined): string | null {
  if (patientHisId == null) return null;
  const trimmed = String(patientHisId).trim();
  if (!trimmed) return null;
  if (trimmed.length > 64) return null;
  return trimmed;
}

export async function appointmentPatientHisIdColumnExists(): Promise<boolean> {
  const column = configuredPatientHisIdColumn();
  try {
    const req = await schedulerRequest();
    const result = await req
      .input("column", sql.NVarChar(128), column)
      .query(`
SELECT TOP (1) c.COLUMN_NAME AS columnName
FROM INFORMATION_SCHEMA.COLUMNS c
WHERE c.TABLE_SCHEMA = N'dbo'
  AND c.TABLE_NAME = N'Appointments'
  AND c.COLUMN_NAME = @column
`);
    return Boolean((result.recordset[0] as { columnName?: string } | undefined)?.columnName);
  } catch {
    return false;
  }
}

/** Status values excluded from patient upcoming/today views (lowercase). */
export const EXCLUDED_APPOINTMENT_STATUSES = [
  "cancelled",
  "canceled",
  "no-show",
  "no show",
  "rescheduled",
] as const;

function buildAppointmentSelect(patientColumn: string): string {
  const pc = bracketId(patientColumn);
  return `
SELECT
  a.ID AS id,
  a.AppointmentReference AS appointmentReference,
  a.DoctorID AS doctorId,
  CONVERT(varchar(10), a.AppointmentDate, 23) AS appointmentDate,
  a.AppointmentTime AS appointmentTime,
  a.Status AS status,
  a.ReasonForVisit AS reasonForVisit,
  CONVERT(varchar(33), a.UpdatedAt, 126) AS updatedAt,
  d.FullName AS doctorName,
  dept.Name AS departmentName,
  sp.Name AS specialtyName
FROM dbo.Appointments a
LEFT JOIN dbo.Doctors d ON d.ID = a.DoctorID
LEFT JOIN dbo.Departments dept ON dept.ID = d.DepartmentID
LEFT JOIN dbo.Specialties sp ON sp.ID = d.SpecialtyID
WHERE a.${pc} = @patientHisId
  AND LOWER(LTRIM(RTRIM(a.Status))) NOT IN (${EXCLUDED_APPOINTMENT_STATUSES.map((s) => `'${s}'`).join(", ")})
`;
}

function mapRow(row: Record<string, unknown>): SchedulerAppointmentRow {
  return {
    id: String(row.id),
    appointmentReference: String(row.appointmentReference),
    doctorId: String(row.doctorId ?? ""),
    appointmentDate: String(row.appointmentDate),
    appointmentTime: row.appointmentTime != null ? String(row.appointmentTime) : null,
    status: String(row.status),
    reasonForVisit: String(row.reasonForVisit),
    doctorName: row.doctorName != null ? String(row.doctorName) : null,
    departmentName: row.departmentName != null ? String(row.departmentName) : null,
    specialtyName: row.specialtyName != null ? String(row.specialtyName) : null,
    updatedAt: row.updatedAt != null ? String(row.updatedAt) : null,
  };
}

export type SchedulerPatientAppointmentsResult =
  | {
      ok: true;
      today: SchedulerAppointmentRow[];
      next: SchedulerAppointmentRow | null;
    }
  | { ok: false; reason: "unconfigured" | "unavailable" };

/**
 * Read-only: today's + next appointment for one portal patient HIS id.
 * Matching key ONLY: Appointments.PatientHisId = patients.patient_his_id
 */
export async function findPatientAppointments(
  patientHisId: string | null | undefined,
  hospitalToday: string,
): Promise<SchedulerPatientAppointmentsResult> {
  const hisId = normalizePatientHisIdForLookup(patientHisId);
  if (!hisId) {
    return { ok: false, reason: "unconfigured" };
  }

  const columnReady = await appointmentPatientHisIdColumnExists();
  if (!columnReady) {
    return { ok: false, reason: "unconfigured" };
  }

  const patientColumn = configuredPatientHisIdColumn();
  const base = buildAppointmentSelect(patientColumn);
  const todaySql = `${base}
  AND a.AppointmentDate = @hospitalToday
  ORDER BY a.AppointmentTime ASC, a.AppointmentReference ASC`;

  const nextSql = `${base}
  AND a.AppointmentDate > @hospitalToday
  ORDER BY a.AppointmentDate ASC, a.AppointmentTime ASC, a.AppointmentReference ASC
  OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY`;

  assertReadOnlySelect(todaySql);
  assertReadOnlySelect(nextSql);

  try {
    const todayReq = await schedulerRequest();
    const todayResult = await todayReq
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("hospitalToday", sql.Date, hospitalToday)
      .query(todaySql);
    const today = (todayResult.recordset as Record<string, unknown>[]).map(mapRow);

    const nextReq = await schedulerRequest();
    const nextResult = await nextReq
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("hospitalToday", sql.Date, hospitalToday)
      .query(nextSql);
    const nextRow = (nextResult.recordset[0] as Record<string, unknown> | undefined) ?? null;

    return {
      ok: true,
      today,
      next: nextRow ? mapRow(nextRow) : null,
    };
  } catch (err) {
    if (isSchedulerUnavailableError(err)) {
      return { ok: false, reason: "unavailable" };
    }
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * Read-only: recent past + today + next appointments for care timeline.
 * Matching key ONLY: Appointments.PatientHisId = patients.patient_his_id
 * Does not invent patients or write to ShanScheduler.
 */
export async function findCareTimelineAppointments(
  patientHisId: string | null | undefined,
  hospitalToday: string,
  options: { pastDays?: number; pastLimit?: number } = {},
): Promise<
  | {
      ok: true;
      recentPast: SchedulerAppointmentRow[];
      today: SchedulerAppointmentRow[];
      next: SchedulerAppointmentRow | null;
    }
  | { ok: false; reason: "unconfigured" | "unavailable" }
> {
  const hisId = normalizePatientHisIdForLookup(patientHisId);
  if (!hisId) {
    return { ok: false, reason: "unconfigured" };
  }

  const columnReady = await appointmentPatientHisIdColumnExists();
  if (!columnReady) {
    return { ok: false, reason: "unconfigured" };
  }

  const pastDays = Math.min(Math.max(options.pastDays ?? 30, 1), 90);
  const pastLimit = Math.min(Math.max(options.pastLimit ?? 10, 1), 20);
  const patientColumn = configuredPatientHisIdColumn();
  const base = buildAppointmentSelect(patientColumn);

  const pastSql = `${base}
  AND a.AppointmentDate >= DATEADD(day, -@pastDays, @hospitalToday)
  AND a.AppointmentDate < @hospitalToday
  ORDER BY a.AppointmentDate DESC, a.AppointmentTime DESC, a.AppointmentReference DESC
  OFFSET 0 ROWS FETCH NEXT @pastLimit ROWS ONLY`;

  const todaySql = `${base}
  AND a.AppointmentDate = @hospitalToday
  ORDER BY a.AppointmentTime ASC, a.AppointmentReference ASC`;

  const nextSql = `${base}
  AND a.AppointmentDate > @hospitalToday
  ORDER BY a.AppointmentDate ASC, a.AppointmentTime ASC, a.AppointmentReference ASC
  OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY`;

  assertReadOnlySelect(pastSql);
  assertReadOnlySelect(todaySql);
  assertReadOnlySelect(nextSql);

  try {
    const pastReq = await schedulerRequest();
    const pastResult = await pastReq
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("hospitalToday", sql.Date, hospitalToday)
      .input("pastDays", sql.Int, pastDays)
      .input("pastLimit", sql.Int, pastLimit)
      .query(pastSql);
    const recentPast = (pastResult.recordset as Record<string, unknown>[]).map(mapRow);

    const todayReq = await schedulerRequest();
    const todayResult = await todayReq
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("hospitalToday", sql.Date, hospitalToday)
      .query(todaySql);
    const today = (todayResult.recordset as Record<string, unknown>[]).map(mapRow);

    const nextReq = await schedulerRequest();
    const nextResult = await nextReq
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("hospitalToday", sql.Date, hospitalToday)
      .query(nextSql);
    const nextRow = (nextResult.recordset[0] as Record<string, unknown> | undefined) ?? null;

    return {
      ok: true,
      recentPast,
      today,
      next: nextRow ? mapRow(nextRow) : null,
    };
  } catch (err) {
    if (isSchedulerUnavailableError(err)) {
      return { ok: false, reason: "unavailable" };
    }
    return { ok: false, reason: "unavailable" };
  }
}

/** Statuses the Appointments page shows under Cancelled, including historical spellings. */
export const CANCELLED_APPOINTMENT_STATUSES = [
  "cancelled",
  "canceled",
  "no-show",
  "no show",
  "noshow",
  "rescheduled",
  "rejected",
  "void",
  "voided",
  "deleted",
] as const;

/** Statuses that still occupy a slot in ShanScheduler. */
const ACTIVE_APPOINTMENT_STATUSES = ["pending", "confirmed"] as const;

export type SchedulerAppointmentLists = {
  upcoming: SchedulerAppointmentRow[];
  past: SchedulerAppointmentRow[];
  cancelled: SchedulerAppointmentRow[];
};

/**
 * Read-only: the patient's appointment lists for the Appointments page.
 * One bounded 13-month SELECT bucketed in TypeScript; nothing is written to ShanScheduler.
 * Matching key ONLY: Appointments.PatientHisId = patients.patient_his_id
 */
export async function findPatientAppointmentLists(
  patientHisId: string | null | undefined,
  hospitalToday: string,
): Promise<
  { ok: true } & SchedulerAppointmentLists | { ok: false; reason: "unconfigured" | "unavailable" }
> {
  const hisId = normalizePatientHisIdForLookup(patientHisId);
  if (!hisId) return { ok: false, reason: "unconfigured" };
  if (!(await appointmentPatientHisIdColumnExists())) return { ok: false, reason: "unconfigured" };

  const pc = bracketId(configuredPatientHisIdColumn());
  // Every status is selected here, so the cancelled tab can be built without a second query.
  const statement = `
SELECT
  a.ID AS id,
  a.AppointmentReference AS appointmentReference,
  a.DoctorID AS doctorId,
  CONVERT(varchar(10), a.AppointmentDate, 23) AS appointmentDate,
  a.AppointmentTime AS appointmentTime,
  a.Status AS status,
  a.ReasonForVisit AS reasonForVisit,
  CONVERT(varchar(33), a.UpdatedAt, 126) AS updatedAt,
  d.FullName AS doctorName,
  dept.Name AS departmentName,
  sp.Name AS specialtyName
FROM dbo.Appointments a
LEFT JOIN dbo.Doctors d ON d.ID = a.DoctorID
LEFT JOIN dbo.Departments dept ON dept.ID = d.DepartmentID
LEFT JOIN dbo.Specialties sp ON sp.ID = d.SpecialtyID
WHERE a.${pc} = @patientHisId
  AND a.AppointmentDate >= DATEADD(MONTH, -13, @hospitalToday)
ORDER BY a.AppointmentDate ASC, a.AppointmentTime ASC, a.AppointmentReference ASC
`;
  assertReadOnlySelect(statement);

  try {
    const req = await schedulerRequest();
    const result = await req
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("hospitalToday", sql.Date, hospitalToday)
      .query(statement);
    const rows = (result.recordset as Record<string, unknown>[]).map(mapRow);

    const upcoming: SchedulerAppointmentRow[] = [];
    const past: SchedulerAppointmentRow[] = [];
    const cancelled: SchedulerAppointmentRow[] = [];
    for (const row of rows) {
      const status = row.status.trim().toLowerCase();
      const isFuture = row.appointmentDate >= hospitalToday;
      if ((CANCELLED_APPOINTMENT_STATUSES as readonly string[]).includes(status)) {
        cancelled.push(row);
      } else if ((ACTIVE_APPOINTMENT_STATUSES as readonly string[]).includes(status) && isFuture) {
        upcoming.push(row);
      } else {
        past.push(row);
      }
    }

    past.sort((a, b) => b.appointmentDate.localeCompare(a.appointmentDate));
    cancelled.sort((a, b) => b.appointmentDate.localeCompare(a.appointmentDate));
    return { ok: true, upcoming, past: past.slice(0, 50), cancelled: cancelled.slice(0, 50) };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export async function checkSchedulerSchemaReady(): Promise<boolean> {
  try {
    await getPool();
    const schedulerDb = bracketId(loadSchedulerDatabaseName());
    const pool = await getPool();
    const result = await pool.request().query(`
SELECT TOP (1) TABLE_NAME AS tableName
FROM ${schedulerDb}.INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA = N'dbo' AND TABLE_NAME = N'Appointments'
`);
    return Boolean((result.recordset[0] as { tableName?: string } | undefined)?.tableName);
  } catch {
    return false;
  }
}

/** Staff desk queue row — one appointment belonging to a ShanScheduler department. */
export type SchedulerDeskAppointment = {
  kind: "exam" | "clinic";
  id: string;
  priorityNumber: string;
  purpose: string | null;
  status: string;
  patientName: string;
  patientHisId: string | null;
  serviceName: string | null;
  departmentName: string | null;
  appointmentTime: string | null;
  createdAt: string | null;
};

export type SchedulerDeskAppointmentsResult =
  | { ok: true; rows: SchedulerDeskAppointment[]; examTablePresent: boolean }
  | { ok: false; reason: "unconfigured" | "unavailable" };

const DESK_APPOINTMENT_STATUSES = ["pending", "confirmed", "in_progress", "completed"];

function normalizeDepartmentName(value: string | null | undefined): string | null {
  const trimmed = String(value ?? "").trim().replace(/\s+/g, " ");
  return trimmed || null;
}

function buildDeskPatientName(row: Record<string, unknown>): string {
  const first = String(row.firstName ?? "").trim();
  const middle = String(row.middleName ?? "").trim();
  const last = String(row.lastName ?? "").trim();
  const given = [first, middle].filter(Boolean).join(" ");
  if (last && given) return `${last.toUpperCase()}, ${given.toUpperCase()}`;
  return [last, given].filter(Boolean).join(" ").trim().toUpperCase();
}

function mapDeskRow(row: Record<string, unknown>): SchedulerDeskAppointment {
  return {
    kind: String(row.kind) === "clinic" ? "clinic" : "exam",
    id: String(row.id),
    priorityNumber: String(row.appointmentReference ?? ""),
    purpose: row.purpose != null ? String(row.purpose).trim().toLowerCase() : null,
    status: String(row.status ?? "").trim().toLowerCase(),
    patientName: buildDeskPatientName(row),
    patientHisId: normalizePatientHisIdForLookup(
      row.patientHisId != null ? String(row.patientHisId) : null,
    ),
    serviceName: row.serviceName != null ? String(row.serviceName).trim() : null,
    departmentName:
      row.departmentName != null ? String(row.departmentName).trim() : null,
    appointmentTime: row.appointmentTime != null ? String(row.appointmentTime).trim() : null,
    createdAt: row.createdAt != null ? String(row.createdAt) : null,
  };
}

const DESK_EXAM_SELECT = `
SELECT
  'exam' AS kind,
  e.ID AS id,
  e.AppointmentReference AS appointmentReference,
  e.Purpose AS purpose,
  e.Status AS status,
  e.PatientFirstName AS firstName,
  e.PatientMiddleName AS middleName,
  e.PatientLastName AS lastName,
  e.PatientHisId AS patientHisId,
  t.Name AS serviceName,
  dept.Name AS departmentName,
  NULL AS appointmentTime,
  CONVERT(varchar(19), e.CreatedAt, 120) AS createdAt
FROM dbo.ExaminationAppointments e
LEFT JOIN dbo.ExaminationTypes t ON t.ID = e.ExaminationTypeID
LEFT JOIN dbo.ExaminationDepartments dept ON dept.ID = t.DepartmentID
WHERE CONVERT(date, e.CreatedAt) = @today
  AND LOWER(LTRIM(RTRIM(e.Status))) IN (${DESK_APPOINTMENT_STATUSES.map((s) => `'${s}'`).join(", ")})
  AND (@departmentName IS NULL
       OR UPPER(LTRIM(RTRIM(dept.Name))) = UPPER(LTRIM(RTRIM(@departmentName))))
`;

function buildDeskClinicSelect(patientColumn: string | null): string {
  const hisIdExpression = patientColumn ? `a.${bracketId(patientColumn)}` : "NULL";
  return `
SELECT
  'clinic' AS kind,
  a.ID AS id,
  a.AppointmentReference AS appointmentReference,
  NULL AS purpose,
  a.Status AS status,
  a.PatientFirstName AS firstName,
  a.PatientMiddleName AS middleName,
  a.PatientLastName AS lastName,
  ${hisIdExpression} AS patientHisId,
  d.FullName AS serviceName,
  dept.Name AS departmentName,
  a.AppointmentTime AS appointmentTime,
  CONVERT(varchar(19), a.CreatedAt, 120) AS createdAt
FROM dbo.Appointments a
LEFT JOIN dbo.Doctors d ON d.ID = a.DoctorID
LEFT JOIN dbo.Departments dept ON dept.ID = d.DepartmentID
WHERE a.AppointmentDate = @today
  AND LOWER(LTRIM(RTRIM(a.Status))) IN (${DESK_APPOINTMENT_STATUSES.map((s) => `'${s}'`).join(", ")})
  AND (@departmentName IS NULL
       OR UPPER(LTRIM(RTRIM(dept.Name))) = UPPER(LTRIM(RTRIM(@departmentName))))
`;
}

async function schedulerTablePresent(tableName: string): Promise<boolean> {
  const req = await schedulerRequest();
  const result = await req
    .input("tableName", sql.NVarChar(128), tableName)
    .query(`
SELECT TOP (1) TABLE_NAME AS tableName
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA = N'dbo' AND TABLE_NAME = @tableName
`);
  return Boolean((result.recordset[0] as { tableName?: string } | undefined)?.tableName);
}

/**
 * Read-only: today's appointment queue for one ShanScheduler department.
 * departmentName null = every department (global staff only).
 * Never writes to ShanScheduler; never returns contact details.
 */
export async function findDeskAppointments(input: {
  departmentName: string | null;
  date: string;
}): Promise<SchedulerDeskAppointmentsResult> {
  const departmentName = normalizeDepartmentName(input.departmentName);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    return { ok: false, reason: "unconfigured" };
  }

  const examSql = DESK_EXAM_SELECT;
  assertReadOnlySelect(examSql);

  try {
    const examTablePresent = await schedulerTablePresent("ExaminationAppointments");
    const clinicColumnReady = await appointmentPatientHisIdColumnExists();
    const clinicSql = buildDeskClinicSelect(clinicColumnReady ? configuredPatientHisIdColumn() : null);
    assertReadOnlySelect(clinicSql);

    const rows: SchedulerDeskAppointment[] = [];

    if (examTablePresent) {
      const req = await schedulerRequest();
      req.input("today", sql.Date, input.date);
      req.input("departmentName", sql.NVarChar(200), departmentName);
      const result = await req.query(examSql);
      rows.push(...(result.recordset as Record<string, unknown>[]).map(mapDeskRow));
    }

    const clinicReq = await schedulerRequest();
    clinicReq.input("today", sql.Date, input.date);
    clinicReq.input("departmentName", sql.NVarChar(200), departmentName);
    const clinicResult = await clinicReq.query(clinicSql);
    rows.push(...(clinicResult.recordset as Record<string, unknown>[]).map(mapDeskRow));

    rows.sort((a, b) => {
      const byCreated = String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""));
      if (byCreated !== 0) return byCreated;
      return a.priorityNumber.localeCompare(b.priorityNumber);
    });

    return { ok: true, rows, examTablePresent };
  } catch (err) {
    if (isSchedulerUnavailableError(err)) return { ok: false, reason: "unavailable" };
    return { ok: false, reason: "unavailable" };
  }
}

/** One clinic appointment booked with one ShanScheduler doctor. */
export type SchedulerDoctorClinicAppointment = {
  id: string;
  appointmentReference: string;
  appointmentDate: string;
  appointmentTime: string | null;
  status: string;
  reasonForVisit: string;
  patientName: string;
  patientHisId: string | null;
  departmentName: string | null;
  specialtyName: string | null;
  doctorName: string | null;
};

export type SchedulerDoctorAppointmentsResult =
  | { ok: true; rows: SchedulerDoctorClinicAppointment[] }
  | { ok: false; reason: "unconfigured" | "unavailable" };

/**
 * ShanScheduler owns the status vocabulary, so the doctor view excludes voided
 * bookings instead of whitelisting known ones — a status this repo has never
 * seen must still reach the doctor, and a doctor may hold any number of
 * bookings for the same date. Cancelled and no-show rows stay hidden, matching
 * the staff desk queue.
 */
const DOCTOR_CLINIC_EXCLUDED_STATUSES = [
  "cancelled",
  "canceled",
  "no_show",
  "no-show",
  "deleted",
  "rejected",
  "void",
  "voided",
];

function buildDoctorClinicSelect(patientColumn: string | null): string {
  const hisIdExpression = patientColumn ? `a.${bracketId(patientColumn)}` : "NULL";
  return `
SELECT TOP (2000)
  a.ID AS id,
  a.AppointmentReference AS appointmentReference,
  CONVERT(varchar(10), a.AppointmentDate, 23) AS appointmentDate,
  a.AppointmentTime AS appointmentTime,
  a.Status AS status,
  a.ReasonForVisit AS reasonForVisit,
  a.PatientFirstName AS firstName,
  a.PatientMiddleName AS middleName,
  a.PatientLastName AS lastName,
  ${hisIdExpression} AS patientHisId,
  d.FullName AS doctorName,
  dept.Name AS departmentName,
  sp.Name AS specialtyName
FROM dbo.Appointments a
LEFT JOIN dbo.Doctors d ON d.ID = a.DoctorID
LEFT JOIN dbo.Departments dept ON dept.ID = d.DepartmentID
LEFT JOIN dbo.Specialties sp ON sp.ID = d.SpecialtyID
WHERE a.DoctorID = @doctorId
  AND a.AppointmentDate BETWEEN @fromDate AND @toDate
  AND ISNULL(LOWER(LTRIM(RTRIM(a.Status))), N'') NOT IN (${DOCTOR_CLINIC_EXCLUDED_STATUSES.map((s) => `'${s}'`).join(", ")})
ORDER BY a.AppointmentDate ASC, a.AppointmentTime ASC, a.AppointmentReference ASC
`;
}

function mapDoctorClinicRow(row: Record<string, unknown>): SchedulerDoctorClinicAppointment {
  return {
    id: String(row.id),
    appointmentReference: String(row.appointmentReference ?? ""),
    appointmentDate: String(row.appointmentDate),
    appointmentTime: row.appointmentTime != null ? String(row.appointmentTime).trim() : null,
    status: String(row.status ?? "").trim().toLowerCase(),
    reasonForVisit: String(row.reasonForVisit ?? "").trim(),
    patientName: buildDeskPatientName(row),
    patientHisId: normalizePatientHisIdForLookup(
      row.patientHisId != null ? String(row.patientHisId) : null,
    ),
    departmentName: row.departmentName != null ? String(row.departmentName).trim() : null,
    specialtyName: row.specialtyName != null ? String(row.specialtyName).trim() : null,
    doctorName: row.doctorName != null ? String(row.doctorName).trim() : null,
  };
}

/**
 * Read-only: clinic appointments booked with one ShanScheduler doctor in a
 * hospital-date window. ShanScheduler owns these rows; the Portal never writes
 * them and never returns patient contact details.
 */
export async function findDoctorClinicAppointments(input: {
  doctorId: string;
  fromDate: string;
  toDate: string;
}): Promise<SchedulerDoctorAppointmentsResult> {
  const doctorId = input.doctorId.trim();
  if (!doctorId || doctorId.length > 50) return { ok: false, reason: "unconfigured" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.toDate)) {
    return { ok: false, reason: "unconfigured" };
  }

  const patientColumn = (await appointmentPatientHisIdColumnExists())
    ? configuredPatientHisIdColumn()
    : null;
  const selectSql = buildDoctorClinicSelect(patientColumn);
  assertReadOnlySelect(selectSql);

  try {
    const req = await schedulerRequest();
    req
      .input("doctorId", sql.VarChar(50), doctorId)
      .input("fromDate", sql.Date, input.fromDate)
      .input("toDate", sql.Date, input.toDate);
    const result = await req.query(selectSql);
    return {
      ok: true,
      rows: (result.recordset as Record<string, unknown>[]).map(mapDoctorClinicRow),
    };
  } catch (err) {
    if (isSchedulerUnavailableError(err)) return { ok: false, reason: "unavailable" };
    return { ok: false, reason: "unavailable" };
  }
}

/** ShanScheduler's ExaminationTypes purpose for collecting a printed result. */
export const GET_RESULT_PURPOSE = "get_result";

export type SchedulerGetResultAppointment = {
  id: string;
  appointmentReference: string;
  status: string;
  patientName: string;
  patientHisId: string | null;
  departmentName: string | null;
  createdAt: string | null;
};

export type SchedulerGetResultLookupResult =
  | { ok: true; rows: SchedulerGetResultAppointment[] }
  | { ok: false; reason: "unconfigured" | "unavailable" };

function buildGetResultSelect(patientScoped: boolean): string {
  const patientPredicate = patientScoped
    ? "e.PatientHisId = @patientHisId"
    : "(@departmentName IS NULL\n       OR UPPER(LTRIM(RTRIM(dept.Name))) = UPPER(LTRIM(RTRIM(@departmentName))))";
  return `
SELECT TOP (2000)
  e.ID AS id,
  e.AppointmentReference AS appointmentReference,
  e.Status AS status,
  e.PatientFirstName AS firstName,
  e.PatientMiddleName AS middleName,
  e.PatientLastName AS lastName,
  e.PatientHisId AS patientHisId,
  dept.Name AS departmentName,
  CONVERT(varchar(19), e.CreatedAt, 120) AS createdAt
FROM dbo.ExaminationAppointments e
LEFT JOIN dbo.ExaminationTypes t ON t.ID = e.ExaminationTypeID
LEFT JOIN dbo.ExaminationDepartments dept ON dept.ID = t.DepartmentID
WHERE ${patientPredicate}
  AND LOWER(LTRIM(RTRIM(e.Purpose))) = @purpose
  AND CONVERT(date, e.CreatedAt) BETWEEN @fromDate AND @toDate
  AND LOWER(LTRIM(RTRIM(e.Status))) IN (${DESK_APPOINTMENT_STATUSES.map((s) => `'${s}'`).join(", ")})
ORDER BY e.CreatedAt DESC, e.ID DESC
`;
}

function mapGetResultRow(row: Record<string, unknown>): SchedulerGetResultAppointment {
  return {
    id: String(row.id),
    appointmentReference: String(row.appointmentReference ?? ""),
    status: String(row.status ?? "").trim().toLowerCase(),
    patientName: buildDeskPatientName(row),
    patientHisId: normalizePatientHisIdForLookup(
      row.patientHisId != null ? String(row.patientHisId) : null,
    ),
    departmentName: row.departmentName != null ? String(row.departmentName).trim() : null,
    createdAt: row.createdAt != null ? String(row.createdAt) : null,
  };
}

async function queryGetResultAppointments(
  selectSql: string,
  bind: (req: Awaited<ReturnType<typeof schedulerRequest>>) => unknown,
): Promise<SchedulerGetResultLookupResult> {
  assertReadOnlySelect(selectSql);
  try {
    if (!(await schedulerTablePresent("ExaminationAppointments"))) {
      return { ok: true, rows: [] };
    }
    const req = await schedulerRequest();
    bind(req);
    req.input("purpose", sql.NVarChar(32), GET_RESULT_PURPOSE);
    const result = await req.query(selectSql);
    return {
      ok: true,
      rows: (result.recordset as Record<string, unknown>[]).map(mapGetResultRow),
    };
  } catch (err) {
    if (isSchedulerUnavailableError(err)) return { ok: false, reason: "unavailable" };
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * Read-only: Get Result appointments booked for one HIS id inside a hospital-date
 * window — the booking the staff desk is handing a result over for.
 * Never writes to ShanScheduler.
 */
export async function findGetResultAppointments(input: {
  patientHisId: string | null | undefined;
  fromDate: string;
  toDate: string;
}): Promise<SchedulerGetResultLookupResult> {
  const hisId = normalizePatientHisIdForLookup(input.patientHisId);
  if (!hisId) return { ok: false, reason: "unconfigured" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.toDate)) {
    return { ok: false, reason: "unconfigured" };
  }

  return queryGetResultAppointments(buildGetResultSelect(true), (req) =>
    req
      .input("patientHisId", sql.NVarChar(64), hisId)
      .input("fromDate", sql.Date, input.fromDate)
      .input("toDate", sql.Date, input.toDate),
  );
}

/**
 * Read-only: every Get Result appointment booked in a hospital-date window,
 * newest first. departmentName null = every department (global staff only).
 * Never writes to ShanScheduler and never returns contact details.
 */
export async function findGetResultAppointmentsInRange(input: {
  departmentName: string | null;
  fromDate: string;
  toDate: string;
}): Promise<SchedulerGetResultLookupResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.toDate)) {
    return { ok: false, reason: "unconfigured" };
  }
  const departmentName = normalizeDepartmentName(input.departmentName);

  return queryGetResultAppointments(buildGetResultSelect(false), (req) =>
    req
      .input("departmentName", sql.NVarChar(200), departmentName)
      .input("fromDate", sql.Date, input.fromDate)
      .input("toDate", sql.Date, input.toDate),
  );
}
