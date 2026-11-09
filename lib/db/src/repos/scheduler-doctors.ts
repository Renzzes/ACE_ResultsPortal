import { schedulerRequest, schedulerSql as sql } from "../scheduler-pool";
import { isSchedulerUnavailableError } from "../scheduler-config";
import { likeContains } from "../sql-helpers";
import { normalizeSchedulerDoctorId } from "./users";

const FORBIDDEN_SQL = /\b(DROP|TRUNCATE|DELETE|ALTER|UPDATE|INSERT|MERGE|CREATE|EXEC|EXECUTE|sp_executesql)\b/i;

function assertReadOnlySelect(sqlText: string): void {
  if (!/^\s*SELECT\b/is.test(sqlText)) {
    throw new SchedulerDoctorLookupError();
  }
  if (FORBIDDEN_SQL.test(sqlText)) {
    throw new SchedulerDoctorLookupError();
  }
}

export class SchedulerDoctorLookupError extends Error {
  constructor() {
    super("SCHEDULER_DOCTOR_QUERY_REJECTED");
    this.name = "SchedulerDoctorLookupError";
  }
}

export type SchedulerDoctor = {
  id: string;
  fullName: string;
  departmentName: string | null;
  specialtyName: string | null;
};

export type SchedulerDoctorSearchResult =
  | { ok: true; rows: SchedulerDoctor[]; truncated: boolean }
  | { ok: false; reason: SchedulerDoctorFailure };

export type SchedulerDoctorLookupResult =
  | { ok: true; doctor: SchedulerDoctor | null }
  | { ok: false; reason: SchedulerDoctorFailure };

export type SchedulerDoctorFailure = "invalid_query" | "unconfigured" | "unavailable";

export const SCHEDULER_DOCTOR_SEARCH_MIN_LENGTH = 2;
export const SCHEDULER_DOCTOR_SEARCH_MAX_LENGTH = 60;
export const SCHEDULER_DOCTOR_SEARCH_LIMIT = 50;

/** Collapse whitespace and reject over-long input; never trims into a wildcard-only pattern. */
export function normalizeSchedulerDoctorQuery(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (trimmed.length < SCHEDULER_DOCTOR_SEARCH_MIN_LENGTH) return null;
  if (trimmed.length > SCHEDULER_DOCTOR_SEARCH_MAX_LENGTH) return null;
  return trimmed;
}

const DOCTOR_SELECT = `
SELECT TOP (@limit)
  d.ID AS id,
  d.FullName AS fullName,
  dept.Name AS departmentName,
  sp.Name AS specialtyName
FROM dbo.Doctors d
LEFT JOIN dbo.Departments dept ON dept.ID = d.DepartmentID
LEFT JOIN dbo.Specialties sp ON sp.ID = d.SpecialtyID
WHERE d.ID LIKE @pattern ESCAPE '\\'
   OR d.FullName LIKE @pattern ESCAPE '\\'
ORDER BY d.FullName ASC, d.ID ASC
`;

function mapDoctor(row: Record<string, unknown>): SchedulerDoctor {
  return {
    id: String(row.id ?? "").trim(),
    fullName: String(row.fullName ?? "").trim(),
    departmentName: row.departmentName != null ? String(row.departmentName).trim() : null,
    specialtyName: row.specialtyName != null ? String(row.specialtyName).trim() : null,
  };
}

function schedulerReason(err: unknown): SchedulerDoctorFailure {
  return isSchedulerUnavailableError(err) ? "unconfigured" : "unavailable";
}

/**
 * Read-only name/ID directory of ShanScheduler doctors, used by the Portal admin
 * to link a Doctor account without typing an ID by hand. ShanScheduler owns these
 * rows; nothing here writes, and no contact or credential columns are read.
 */
export async function searchSchedulerDoctors(
  rawQuery: string,
  limit = SCHEDULER_DOCTOR_SEARCH_LIMIT,
): Promise<SchedulerDoctorSearchResult> {
  const term = normalizeSchedulerDoctorQuery(rawQuery);
  if (!term) return { ok: false, reason: "invalid_query" };

  assertReadOnlySelect(DOCTOR_SELECT);

  const capped = Math.min(Math.max(Math.trunc(limit) || 1, 1), SCHEDULER_DOCTOR_SEARCH_LIMIT);

  try {
    const req = await schedulerRequest();
    req
      .input("pattern", sql.NVarChar(200), likeContains(term))
      .input("limit", sql.Int, capped + 1);
    const result = await req.query(DOCTOR_SELECT);
    const rows = (result.recordset as Record<string, unknown>[])
      .map(mapDoctor)
      .filter((doctor) => doctor.id && doctor.fullName);
    return {
      ok: true,
      rows: rows.slice(0, capped),
      truncated: rows.length > capped,
    };
  } catch (err) {
    return { ok: false, reason: schedulerReason(err) };
  }
}

const DOCTOR_BY_ID_SELECT = `
SELECT TOP (1)
  d.ID AS id,
  d.FullName AS fullName,
  dept.Name AS departmentName,
  sp.Name AS specialtyName
FROM dbo.Doctors d
LEFT JOIN dbo.Departments dept ON dept.ID = d.DepartmentID
LEFT JOIN dbo.Specialties sp ON sp.ID = d.SpecialtyID
WHERE d.ID = @doctorId
`;

/** Exact read-only lookup so a stored link can be shown as a name instead of a bare code. */
export async function findSchedulerDoctorById(
  rawId: string,
): Promise<SchedulerDoctorLookupResult> {
  const doctorId = normalizeSchedulerDoctorId(rawId);
  if (!doctorId) return { ok: false, reason: "invalid_query" };
  assertReadOnlySelect(DOCTOR_BY_ID_SELECT);

  try {
    const req = await schedulerRequest();
    req.input("doctorId", sql.VarChar(50), doctorId);
    const result = await req.query(DOCTOR_BY_ID_SELECT);
    const row = result.recordset[0] as Record<string, unknown> | undefined;
    if (!row) return { ok: true, doctor: null };
    const doctor = mapDoctor(row);
    return { ok: true, doctor: doctor.id ? doctor : null };
  } catch (err) {
    return { ok: false, reason: schedulerReason(err) };
  }
}
