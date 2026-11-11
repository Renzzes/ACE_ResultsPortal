import { getPool, request, sql } from "../pool";

/**
 * dbo.identity_captures (migration 031): one row per document unlock grant recording who was
 * holding the device. A row starts `pending` at unlock and moves exactly once to `captured`
 * or `declined`. A row still `pending` means the patient neither captured nor declined.
 */

export type IdentityCaptureStatus = "pending" | "captured" | "declined";

export const IDENTITY_CAPTURE_DECLINE_REASONS = [
  "user_declined",
  "permission_denied",
  "no_camera",
  "insecure_context",
  "unsupported",
  "camera_error",
  "upload_failed",
] as const;
export type IdentityCaptureDeclineReason = (typeof IDENTITY_CAPTURE_DECLINE_REASONS)[number];

export const IDENTITY_CAPTURE_LOCATION_STATUSES = [
  "captured",
  "denied",
  "unavailable",
  "timeout",
  "unsupported",
] as const;
export type IdentityCaptureLocationStatus = (typeof IDENTITY_CAPTURE_LOCATION_STATUSES)[number];

/** Device-reported position at the moment of the photo (migration 033). */
export interface IdentityCaptureLocation {
  status: IdentityCaptureLocationStatus;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  recordedAt: Date | null;
}

export interface IdentityCaptureRow {
  id: number;
  grantId: string;
  patientId: number | null;
  patientHisId: string;
  resultId: number | null;
  resultLabel: string;
  sessionPublicId: string | null;
  status: IdentityCaptureStatus;
  declineReason: IdentityCaptureDeclineReason | null;
  fileKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  unlockIpAddress: string;
  unlockUserAgent: string | null;
  captureIpAddress: string | null;
  captureUserAgent: string | null;
  unlockedAt: Date;
  resolvedAt: Date | null;
  imagePurgedAt: Date | null;
  /** Null when the row predates migration 033 or no location was sent. */
  location: IdentityCaptureLocation | null;
}

const BASE_COLUMNS = `
  id, grant_id, patient_id, patient_his_id, result_id, result_label, session_public_id, status,
  decline_reason, file_key, sha256, size_bytes, unlock_ip_address, unlock_user_agent,
  capture_ip_address, capture_user_agent, unlocked_at, resolved_at, image_purged_at
`;
const LOCATION_COLUMNS = `, location_status, latitude, longitude, location_accuracy_m, location_recorded_at`;

let locationColumnsPresent: boolean | null = null;

/** True once migration 033 added the location tag columns. */
export async function locationColumnsExist(): Promise<boolean> {
  if (locationColumnsPresent) return true;
  try {
    await getPool();
    const result = await request().query(
      `SELECT CASE WHEN COL_LENGTH(N'dbo.identity_captures', N'location_status') IS NULL THEN 0 ELSE 1 END AS present`,
    );
    locationColumnsPresent = Number((result.recordset[0] as { present: number } | undefined)?.present ?? 0) === 1;
  } catch {
    locationColumnsPresent = false;
  }
  return locationColumnsPresent;
}

async function columns(): Promise<string> {
  return (await locationColumnsExist()) ? BASE_COLUMNS + LOCATION_COLUMNS : BASE_COLUMNS;
}

function mapLocation(row: Record<string, unknown>): IdentityCaptureLocation | null {
  if (row.location_status == null) return null;
  const number = (value: unknown) => (value == null ? null : Number(value));
  return {
    status: String(row.location_status) as IdentityCaptureLocationStatus,
    latitude: number(row.latitude),
    longitude: number(row.longitude),
    accuracyM: number(row.location_accuracy_m),
    recordedAt: date(row.location_recorded_at),
  };
}

function date(value: unknown): Date | null {
  return value == null ? null : new Date(value as string | Date);
}

function mapRow(row: Record<string, unknown>): IdentityCaptureRow {
  return {
    id: Number(row.id),
    grantId: String(row.grant_id).trim(),
    patientId: row.patient_id == null ? null : Number(row.patient_id),
    patientHisId: String(row.patient_his_id),
    resultId: row.result_id == null ? null : Number(row.result_id),
    resultLabel: String(row.result_label ?? ""),
    sessionPublicId: row.session_public_id == null ? null : String(row.session_public_id).trim(),
    status: String(row.status) as IdentityCaptureStatus,
    declineReason: row.decline_reason == null ? null : (String(row.decline_reason) as IdentityCaptureDeclineReason),
    fileKey: row.file_key == null ? null : String(row.file_key),
    sha256: row.sha256 == null ? null : String(row.sha256).trim(),
    sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
    unlockIpAddress: String(row.unlock_ip_address),
    unlockUserAgent: row.unlock_user_agent == null ? null : String(row.unlock_user_agent),
    captureIpAddress: row.capture_ip_address == null ? null : String(row.capture_ip_address),
    captureUserAgent: row.capture_user_agent == null ? null : String(row.capture_user_agent),
    unlockedAt: date(row.unlocked_at)!,
    resolvedAt: date(row.resolved_at),
    imagePurgedAt: date(row.image_purged_at),
    location: mapLocation(row),
  };
}

let tablePresent: boolean | null = null;

export async function schemaReady(): Promise<boolean> {
  if (tablePresent) return true;
  try {
    await getPool();
    const result = await request().query(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.identity_captures', N'U') IS NULL THEN 0 ELSE 1 END AS present`,
    );
    tablePresent = Number((result.recordset[0] as { present: number } | undefined)?.present ?? 0) === 1;
  } catch {
    tablePresent = false;
  }
  return tablePresent;
}

export async function recordUnlock(input: {
  grantId: string;
  patientId: number;
  patientHisId: string;
  resultId: number;
  resultLabel: string;
  sessionPublicId: string | null;
  ipAddress: string;
  userAgent: string | null;
}): Promise<void> {
  await getPool();
  await request()
    .input("grantId", sql.Char(22), input.grantId)
    .input("patientId", sql.Int, input.patientId)
    .input("patientHisId", sql.NVarChar(64), input.patientHisId)
    .input("resultId", sql.Int, input.resultId)
    .input("resultLabel", sql.NVarChar(260), input.resultLabel.slice(0, 260))
    .input("sessionPublicId", sql.Char(22), input.sessionPublicId)
    .input("ipAddress", sql.NVarChar(64), input.ipAddress)
    .input("userAgent", sql.NVarChar(512), input.userAgent)
    .query(
      `INSERT INTO dbo.identity_captures
         (grant_id, patient_id, patient_his_id, result_id, result_label, session_public_id, status,
          unlock_ip_address, unlock_user_agent)
       VALUES (@grantId, @patientId, @patientHisId, @resultId, @resultLabel, @sessionPublicId, 'pending',
          @ipAddress, @userAgent)`,
    );
}

export async function findByGrantId(grantId: string): Promise<IdentityCaptureRow | undefined> {
  await getPool();
  const result = await request()
    .input("grantId", sql.Char(22), grantId)
    .query(`SELECT ${await columns()} FROM dbo.identity_captures WHERE grant_id = @grantId`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapRow(row) : undefined;
}

/** Resolves a pending row. Returns false when the grant already captured or declined. */
export async function resolvePending(input: {
  grantId: string;
  status: "captured" | "declined";
  declineReason: IdentityCaptureDeclineReason | null;
  fileKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  ipAddress: string;
  userAgent: string | null;
  location: IdentityCaptureLocation | null;
}): Promise<boolean> {
  await getPool();
  const withLocation = input.location != null && (await locationColumnsExist());
  const req = request()
    .input("grantId", sql.Char(22), input.grantId)
    .input("status", sql.VarChar(16), input.status)
    .input("declineReason", sql.VarChar(32), input.declineReason)
    .input("fileKey", sql.NVarChar(100), input.fileKey)
    .input("sha256", sql.Char(64), input.sha256)
    .input("sizeBytes", sql.Int, input.sizeBytes)
    .input("ipAddress", sql.NVarChar(64), input.ipAddress)
    .input("userAgent", sql.NVarChar(512), input.userAgent);
  if (withLocation) {
    req
      .input("locationStatus", sql.VarChar(16), input.location!.status)
      .input("latitude", sql.Decimal(9, 6), input.location!.latitude)
      .input("longitude", sql.Decimal(9, 6), input.location!.longitude)
      .input("accuracyM", sql.Int, input.location!.accuracyM)
      .input("locationAt", sql.DateTimeOffset, input.location!.recordedAt);
  }
  const locationSet = withLocation
    ? `, location_status = @locationStatus, latitude = @latitude, longitude = @longitude,
           location_accuracy_m = @accuracyM, location_recorded_at = @locationAt`
    : "";
  const result = await req.query(
    `UPDATE dbo.identity_captures
     SET status = @status, decline_reason = @declineReason, file_key = @fileKey, sha256 = @sha256,
         size_bytes = @sizeBytes, capture_ip_address = @ipAddress, capture_user_agent = @userAgent,
         resolved_at = SYSDATETIMEOFFSET()${locationSet}
     WHERE grant_id = @grantId AND status = 'pending'`,
  );
  return (result.rowsAffected[0] ?? 0) > 0;
}

export async function countCapturedSince(patientId: number, since: Date): Promise<number> {
  await getPool();
  const result = await request()
    .input("patientId", sql.Int, patientId)
    .input("since", sql.DateTimeOffset, since)
    .query(
      `SELECT COUNT(*) AS total FROM dbo.identity_captures
       WHERE patient_id = @patientId AND status = 'captured' AND resolved_at >= @since`,
    );
  return Number((result.recordset[0] as { total: number }).total ?? 0);
}

export async function listForPatientHisId(patientHisId: string, limit: number): Promise<IdentityCaptureRow[]> {
  await getPool();
  const result = await request()
    .input("patientHisId", sql.NVarChar(64), patientHisId)
    .input("limit", sql.Int, limit)
    .query(
      `SELECT TOP (@limit) ${await columns()} FROM dbo.identity_captures
       WHERE patient_his_id = @patientHisId
       ORDER BY unlocked_at DESC`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

export async function findById(id: number): Promise<IdentityCaptureRow | undefined> {
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`SELECT ${await columns()} FROM dbo.identity_captures WHERE id = @id`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapRow(row) : undefined;
}

/** Captured images whose retention window has passed and whose file still exists. */
export async function listImagesCapturedBefore(before: Date, limit: number): Promise<IdentityCaptureRow[]> {
  await getPool();
  const result = await request()
    .input("before", sql.DateTimeOffset, before)
    .input("limit", sql.Int, limit)
    .query(
      `SELECT TOP (@limit) ${await columns()} FROM dbo.identity_captures
       WHERE status = 'captured' AND file_key IS NOT NULL AND resolved_at < @before
       ORDER BY resolved_at`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

export async function markImagePurged(id: number): Promise<void> {
  await getPool();
  await request()
    .input("id", sql.Int, id)
    .query(
      `UPDATE dbo.identity_captures
       SET file_key = NULL, image_purged_at = SYSDATETIMEOFFSET()
       WHERE id = @id`,
    );
}
