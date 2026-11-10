/**
 * LiveDB_ACE physician directory — read-only.
 *
 * The payables view is the only hospital object that reliably pairs a
 * FK_psDatacenter with a physician name, and `description = 'DOCTORS'` is the
 * voucher family the Portal reports professional fees from. Nothing here
 * writes, and no contact column is read.
 */
import { hisRequest, hisSql as sql } from "../his-pool";
import { isHospitalUnavailableError } from "../hospital-config";
import { likeContains } from "../sql-helpers";
import { LEDGER_FLAG_PREDICATE } from "./physician-payments";
import { normalizeHisDatacenterId } from "./users";

const FORBIDDEN_SQL = /\b(DROP|TRUNCATE|DELETE|ALTER|UPDATE|INSERT|MERGE|CREATE|EXEC|EXECUTE|sp_executesql)\b/i;

const VOUCHER_VIEW = "dbo.vwVouchersPayableMstrList";

/** The voucher family that identifies a row as a physician payable. */
const DOCTORS_DESCRIPTION = "DOCTORS";

function assertReadOnlySelect(sqlText: string): void {
  if (!/^\s*SELECT\b/is.test(sqlText)) {
    throw new HospitalDoctorLookupError();
  }
  if (FORBIDDEN_SQL.test(sqlText)) {
    throw new HospitalDoctorLookupError();
  }
}

export class HospitalDoctorLookupError extends Error {
  constructor() {
    super("HOSPITAL_DOCTOR_QUERY_REJECTED");
    this.name = "HospitalDoctorLookupError";
  }
}

export type HospitalDoctor = {
  datacenterId: number;
  fullName: string;
  firstName: string;
  lastName: string;
  voucherCount: number;
  lastVoucherDate: string | null;
};

export type HospitalDoctorFailure = "invalid_query" | "unconfigured" | "unavailable";

export type HospitalDoctorSearchResult =
  | { ok: true; rows: HospitalDoctor[]; truncated: boolean }
  | { ok: false; reason: HospitalDoctorFailure; detail?: string };

export type HospitalDoctorLookupResult =
  | { ok: true; doctor: HospitalDoctor | null }
  | { ok: false; reason: HospitalDoctorFailure; detail?: string };

export const HOSPITAL_DOCTOR_SEARCH_MIN_LENGTH = 2;
export const HOSPITAL_DOCTOR_SEARCH_MAX_LENGTH = 60;
export const HOSPITAL_DOCTOR_SEARCH_LIMIT = 50;

export function normalizeHospitalDoctorQuery(value: unknown): string | null {
  const trimmed = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (trimmed.length < HOSPITAL_DOCTOR_SEARCH_MIN_LENGTH) return null;
  if (trimmed.length > HOSPITAL_DOCTOR_SEARCH_MAX_LENGTH) return null;
  return trimmed;
}

/**
 * Hospital names are stored as "LAST, FIRST OTHER…". Splitting on the first
 * comma is the only rule the ledger supports; anything after the first given
 * name belongs to the middle/suffix and the Portal has no column for it.
 */
export function splitHospitalFullName(value: string): {
  firstName: string;
  lastName: string;
} {
  const text = value.replace(/\s+/g, " ").trim();
  const comma = text.indexOf(",");
  if (comma === -1) return { firstName: "", lastName: text };
  return {
    lastName: text.slice(0, comma).trim(),
    firstName: text.slice(comma + 1).trim().split(" ")[0] ?? "",
  };
}

const DIRECTORY_SELECT = `
SELECT TOP (@limit)
  p.FK_psDatacenter AS datacenterId,
  MAX(p.fullname)   AS fullName,
  COUNT(*)          AS voucherCount,
  MAX(p.docdate)    AS lastVoucherDate
FROM ${VOUCHER_VIEW} p
WHERE p.FK_psDatacenter IS NOT NULL
  AND UPPER(LTRIM(RTRIM(p.description))) = @description
  AND p.fullname LIKE @pattern ESCAPE '\\'
${LEDGER_FLAG_PREDICATE}
GROUP BY p.FK_psDatacenter
ORDER BY MAX(p.fullname) ASC, p.FK_psDatacenter ASC
`;

const DIRECTORY_BY_ID_SELECT = `
SELECT TOP (1)
  p.FK_psDatacenter AS datacenterId,
  MAX(p.fullname)   AS fullName,
  COUNT(*)          AS voucherCount,
  MAX(p.docdate)    AS lastVoucherDate
FROM ${VOUCHER_VIEW} p
WHERE p.FK_psDatacenter = @datacenterId
  AND UPPER(LTRIM(RTRIM(p.description))) = @description
${LEDGER_FLAG_PREDICATE}
GROUP BY p.FK_psDatacenter
`;

function mapDoctor(row: Record<string, unknown>): HospitalDoctor {
  const fullName = String(row.fullName ?? "").trim();
  const { firstName, lastName } = splitHospitalFullName(fullName);
  const date = row.lastVoucherDate;
  return {
    datacenterId: normalizeHisDatacenterId(row.datacenterId) ?? 0,
    fullName,
    firstName,
    lastName,
    voucherCount: Number(row.voucherCount ?? 0) || 0,
    lastVoucherDate:
      date instanceof Date
        ? date.toISOString().slice(0, 10)
        : date == null
          ? null
          : String(date).slice(0, 10),
  };
}

function failureReason(err: unknown): HospitalDoctorFailure {
  return isHospitalUnavailableError(err) ? "unconfigured" : "unavailable";
}

/** The SQL Server message, so an operator can tell a missing grant from a wrong database name. */
function failureDetail(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function runDirectory(
  select: string,
  bind: (req: Awaited<ReturnType<typeof hisRequest>>) => void,
): Promise<
  | { ok: true; rows: HospitalDoctor[] }
  | { ok: false; reason: HospitalDoctorFailure; detail: string }
> {
  assertReadOnlySelect(select);
  try {
    const req = await hisRequest();
    req.input("description", sql.NVarChar(30), DOCTORS_DESCRIPTION);
    bind(req);
    const result = await req.query(select);
    const rows = (result.recordset as Record<string, unknown>[])
      .map(mapDoctor)
      .filter((doctor) => doctor.datacenterId > 0 && doctor.fullName);
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, reason: failureReason(err), detail: failureDetail(err) };
  }
}

/**
 * Search the physician payables directory by name so an admin can create a
 * Doctor account from real hospital data instead of guessing an ID.
 */
export async function searchHospitalDoctors(
  rawQuery: string,
  limit = HOSPITAL_DOCTOR_SEARCH_LIMIT,
): Promise<HospitalDoctorSearchResult> {
  const term = normalizeHospitalDoctorQuery(rawQuery);
  if (!term) return { ok: false, reason: "invalid_query" };

  const capped = Math.min(Math.max(Math.trunc(limit) || 1, 1), HOSPITAL_DOCTOR_SEARCH_LIMIT);
  const result = await runDirectory(DIRECTORY_SELECT, (req) => {
    req.input("pattern", sql.NVarChar(200), likeContains(term));
    req.input("limit", sql.Int, capped + 1);
  });
  if (result.ok === false) return result;
  return { ok: true, rows: result.rows.slice(0, capped), truncated: result.rows.length > capped };
}

/** Exact lookup so a stored HIS link can be shown as a name instead of a bare number. */
export async function findHospitalDoctorByDatacenterId(
  rawId: unknown,
): Promise<HospitalDoctorLookupResult> {
  const datacenterId = normalizeHisDatacenterId(rawId);
  if (!datacenterId) return { ok: false, reason: "invalid_query" };
  const result = await runDirectory(DIRECTORY_BY_ID_SELECT, (req) => {
    req.input("datacenterId", sql.Int, datacenterId);
  });
  if (result.ok === false) return result;
  return { ok: true, doctor: result.rows[0] ?? null };
}

export { VOUCHER_VIEW as HOSPITAL_DOCTOR_VIEW, DOCTORS_DESCRIPTION as HOSPITAL_DOCTORS_DESCRIPTION };
