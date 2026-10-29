import { getPool, request, sql } from "../pool";

/**
 * Portal-side record of Get Result appointments the staff desk has handed over.
 *
 * ShanScheduler owns the appointment and its GR- priority number but keeps no
 * trace of the handover, so the Portal records it here. Rows are keyed on
 * (appointment_kind, appointment_id) mirroring ShanScheduler's
 * dbo.ExaminationAppointments — never joined across databases, because
 * ACEPortal_Reader holds SELECT rights on ShanScheduler alone.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Upper bound on one read; a hospital day is dozens of handovers, a month a few hundred. */
const RECORD_CAP = 2000;

export type AppointmentServeAction = "download" | "print";

export type AppointmentServeInput = {
  appointmentKind: "exam" | "clinic";
  appointmentId: string;
  appointmentReference: string;
  patientHisId: string | null;
  patientName: string;
  requestType: string;
  resultId: number | null;
  departmentCode: string | null;
  servedByUserId: number | null;
  servedByName: string | null;
  action: AppointmentServeAction;
  ipAddress: string;
};

export type AppointmentServeRow = {
  id: number;
  appointmentKind: "exam" | "clinic";
  appointmentId: string;
  appointmentReference: string;
  patientHisId: string | null;
  patientName: string;
  requestType: string;
  resultId: number | null;
  departmentCode: string | null;
  servedByUserId: number | null;
  servedByName: string | null;
  action: AppointmentServeAction;
  ipAddress: string;
  createdAt: string;
};

function normalizeKind(value: unknown): "exam" | "clinic" | null {
  const kind = String(value ?? "").trim().toLowerCase();
  if (kind === "exam" || kind === "clinic") return kind;
  return null;
}

function nullable(value: unknown, max: number): string | null {
  const trimmed = String(value ?? "").trim();
  if (!trimmed || trimmed === "null" || trimmed === "undefined") return null;
  return trimmed.slice(0, max);
}

function truncate(value: string, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function mapServeRow(row: Record<string, unknown>): AppointmentServeRow {
  return {
    id: Number(row.id),
    appointmentKind: normalizeKind(row.appointmentKind) ?? "exam",
    appointmentId: String(row.appointmentId ?? ""),
    appointmentReference: String(row.appointmentReference ?? ""),
    patientHisId: nullable(row.patientHisId, 64),
    patientName: String(row.patientName ?? ""),
    requestType: String(row.requestType ?? "other"),
    resultId: row.resultId == null ? null : Number(row.resultId),
    departmentCode: nullable(row.departmentCode, 32),
    servedByUserId: row.servedByUserId == null ? null : Number(row.servedByUserId),
    servedByName: nullable(row.servedByName, 200),
    action: String(row.action ?? "").trim().toLowerCase() === "print" ? "print" : "download",
    ipAddress: String(row.ipAddress ?? ""),
    createdAt: String(row.createdAt ?? ""),
  };
}

const SERVE_COLUMNS = `id, appointment_kind AS appointmentKind, appointment_id AS appointmentId,
       appointment_reference AS appointmentReference, patient_his_id AS patientHisId,
       patient_name AS patientName, request_type AS requestType, result_id AS resultId,
       department_code AS departmentCode, served_by_user_id AS servedByUserId,
       served_by_name AS servedByName, action, ip_address AS ipAddress,
       CONVERT(varchar(40), created_at, 127) AS createdAt`;

/** True once dbo.result_appointment_serves exists in ACE_ResultsPortal. */
export async function appointmentServeSchemaReady(): Promise<boolean> {
  try {
    await getPool();
    const result = await request().query(
      `SELECT OBJECT_ID(N'dbo.result_appointment_serves', N'U') AS objectId`,
    );
    return (result.recordset[0] as { objectId?: unknown } | undefined)?.objectId != null;
  } catch {
    return false;
  }
}

/**
 * Insert one serve. Idempotent on (appointment_kind, appointment_id): an
 * appointment is handed over once, so a second print or download for the same
 * GR- row returns false rather than duplicating history.
 */
export async function recordAppointmentServe(input: AppointmentServeInput): Promise<boolean> {
  const kind = normalizeKind(input.appointmentKind);
  const appointmentId = truncate(input.appointmentId, 64);
  const reference = truncate(input.appointmentReference, 64);
  if (!kind || !appointmentId || !reference) return false;

  await getPool();
  const result = await request()
    .input("appointmentKind", sql.NVarChar(16), kind)
    .input("appointmentId", sql.NVarChar(64), appointmentId)
    .input("appointmentReference", sql.NVarChar(64), reference)
    .input("patientHisId", sql.NVarChar(64), nullable(input.patientHisId, 64))
    .input("patientName", sql.NVarChar(200), truncate(input.patientName, 200))
    .input("requestType", sql.NVarChar(32), truncate(input.requestType, 32) || "other")
    .input("resultId", sql.Int, input.resultId ?? null)
    .input("departmentCode", sql.NVarChar(32), nullable(input.departmentCode, 32))
    .input("servedByUserId", sql.Int, input.servedByUserId ?? null)
    .input("servedByName", sql.NVarChar(200), nullable(input.servedByName, 200))
    .input("action", sql.NVarChar(16), input.action === "print" ? "print" : "download")
    .input("ipAddress", sql.NVarChar(64), truncate(input.ipAddress, 64) || "0.0.0.0")
    .query(`
INSERT INTO dbo.result_appointment_serves
  (appointment_kind, appointment_id, appointment_reference, patient_his_id, patient_name,
   request_type, result_id, department_code, served_by_user_id, served_by_name, action, ip_address)
OUTPUT INSERTED.id AS id
SELECT v.kind, v.appointment_id, v.appointment_reference, v.patient_his_id, v.patient_name,
       v.request_type, v.result_id, v.department_code, v.served_by_user_id, v.served_by_name,
       v.action, v.ip_address
FROM (VALUES (
  @appointmentKind, @appointmentId, @appointmentReference, @patientHisId, @patientName,
  @requestType, @resultId, @departmentCode, @servedByUserId, @servedByName, @action, @ipAddress
)) AS v(
  kind, appointment_id, appointment_reference, patient_his_id, patient_name,
  request_type, result_id, department_code, served_by_user_id, served_by_name, action, ip_address)
WHERE NOT EXISTS (
  SELECT 1 FROM dbo.result_appointment_serves s
  WHERE s.appointment_kind = v.kind AND s.appointment_id = v.appointment_id
);
`);
  return (result.recordset as unknown[]).length > 0;
}

/**
 * Handovers recorded inside a hospital-date window, newest first.
 * departmentCode null = every department (global staff only).
 */
export async function listAppointmentServeRecords(input: {
  fromDate: string;
  toDate: string;
  departmentCode?: string | null;
}): Promise<AppointmentServeRow[]> {
  if (!ISO_DATE.test(input.fromDate) || !ISO_DATE.test(input.toDate)) return [];
  const departmentCode = input.departmentCode?.trim() || null;

  await getPool();
  const req = await request();
  req.input("fromDate", sql.Date, input.fromDate);
  req.input("toDate", sql.Date, input.toDate);
  req.input("cap", sql.Int, RECORD_CAP);
  const where = departmentCode
    ? `CONVERT(date, created_at) BETWEEN @fromDate AND @toDate
       AND UPPER(LTRIM(RTRIM(department_code))) = UPPER(LTRIM(RTRIM(@departmentCode)))`
    : `CONVERT(date, created_at) BETWEEN @fromDate AND @toDate`;
  if (departmentCode) {
    req.input("departmentCode", sql.NVarChar(32), departmentCode.slice(0, 32));
  }
  const result = await req.query(`
SELECT TOP (@cap) ${SERVE_COLUMNS}
FROM dbo.result_appointment_serves
WHERE ${where}
ORDER BY created_at DESC, id DESC;
`);
  return (result.recordset as Record<string, unknown>[]).map(mapServeRow);
}

/**
 * Hospital IDs that already have a released result in the Portal.
 * Used only to label an unserved appointment "For Release" on the appointments
 * page — it never gates access, so ShanScheduler stays the single eligibility rule.
 */
export async function listHisIdsWithReleasedResult(
  patientHisIds: string[],
): Promise<Set<string>> {
  const ids = [...new Set(patientHisIds.map((id) => truncate(id, 64)).filter(Boolean))];
  if (ids.length === 0) return new Set();

  await getPool();
  const req = await request();
  const params = ids.map((id, index) => {
    const name = `hisId${index}`;
    req.input(name, sql.NVarChar(64), id);
    return `@${name}`;
  });
  const result = await req.query(`
SELECT DISTINCT p.patient_his_id AS patientHisId
FROM dbo.results r
INNER JOIN dbo.patients p ON p.id = r.patient_id
WHERE LOWER(LTRIM(RTRIM(r.status))) = N'released'
  AND p.patient_his_id IN (${params.join(", ")});
`);
  return new Set(
    (result.recordset as Record<string, unknown>[])
      .map((row) => String(row.patientHisId ?? "").trim())
      .filter(Boolean),
  );
}
