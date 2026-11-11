import type { Transaction } from "mssql";
import { getPool, request, sql } from "../pool";

/**
 * dbo.patient_identity_documents (migration 032): government ID images collected at portal
 * registration. One submission = a front row and a back row sharing submission_id. A review
 * decision applies to both rows. After approval the images are deleted on a short grace period;
 * the SHA-256, verdict, reviewer and times stay.
 */

export type IdentityDocumentSide = "front" | "back";
export type IdentityDocumentStatus = "pending" | "approved" | "rejected" | "superseded" | "expired";

export interface IdentityDocumentRow {
  id: number;
  submissionId: string;
  patientHisId: string;
  patientId: number | null;
  side: IdentityDocumentSide;
  contentType: "image/jpeg" | "image/png";
  sha256: string;
  sizeBytes: number;
  fileKey: string | null;
  reviewStatus: IdentityDocumentStatus;
  reviewReason: string | null;
  reviewedById: number | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  submittedAt: Date;
  submittedIpAddress: string;
  submittedUserAgent: string | null;
  imagesDeletedAt: Date | null;
}

const COLUMNS = `
  id, submission_id, patient_his_id, patient_id, side, content_type, sha256, size_bytes, file_key,
  review_status, review_reason, reviewed_by_id, reviewed_by_name, reviewed_at, submitted_at,
  submitted_ip_address, submitted_user_agent, images_deleted_at
`;

/**
 * A submission is reviewable once a portal account exists for its HIS id. Derived at query
 * time from dbo.patients, so there is no separate "registered" flag that could fail to be set.
 */
const HAS_PORTAL_ACCOUNT = `EXISTS (
  SELECT 1 FROM dbo.patients p
  WHERE p.patient_his_id = d.patient_his_id AND p.portal_user_id IS NOT NULL
)`;

function date(value: unknown): Date | null {
  return value == null ? null : new Date(value as string | Date);
}

function mapRow(row: Record<string, unknown>): IdentityDocumentRow {
  return {
    id: Number(row.id),
    submissionId: String(row.submission_id).trim(),
    patientHisId: String(row.patient_his_id),
    patientId: row.patient_id == null ? null : Number(row.patient_id),
    side: String(row.side) as IdentityDocumentSide,
    contentType: String(row.content_type) as IdentityDocumentRow["contentType"],
    sha256: String(row.sha256).trim(),
    sizeBytes: Number(row.size_bytes),
    fileKey: row.file_key == null ? null : String(row.file_key),
    reviewStatus: String(row.review_status) as IdentityDocumentStatus,
    reviewReason: row.review_reason == null ? null : String(row.review_reason),
    reviewedById: row.reviewed_by_id == null ? null : Number(row.reviewed_by_id),
    reviewedByName: row.reviewed_by_name == null ? null : String(row.reviewed_by_name),
    reviewedAt: date(row.reviewed_at),
    submittedAt: date(row.submitted_at)!,
    submittedIpAddress: String(row.submitted_ip_address),
    submittedUserAgent: row.submitted_user_agent == null ? null : String(row.submitted_user_agent),
    imagesDeletedAt: date(row.images_deleted_at),
  };
}

let tablePresent: boolean | null = null;

export async function schemaReady(): Promise<boolean> {
  if (tablePresent) return true;
  try {
    await getPool();
    const result = await request().query(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.patient_identity_documents', N'U') IS NULL THEN 0 ELSE 1 END AS present`,
    );
    tablePresent = Number((result.recordset[0] as { present: number } | undefined)?.present ?? 0) === 1;
  } catch {
    tablePresent = false;
  }
  return tablePresent;
}

export async function insertDocument(
  input: {
    submissionId: string;
    patientHisId: string;
    patientId: number | null;
    side: IdentityDocumentSide;
    contentType: IdentityDocumentRow["contentType"];
    sha256: string;
    sizeBytes: number;
    fileKey: string;
    ipAddress: string;
    userAgent: string | null;
  },
  tx: Transaction,
): Promise<void> {
  await request(tx)
    .input("submissionId", sql.Char(22), input.submissionId)
    .input("patientHisId", sql.NVarChar(64), input.patientHisId)
    .input("patientId", sql.Int, input.patientId)
    .input("side", sql.VarChar(8), input.side)
    .input("contentType", sql.VarChar(16), input.contentType)
    .input("sha256", sql.Char(64), input.sha256)
    .input("sizeBytes", sql.Int, input.sizeBytes)
    .input("fileKey", sql.NVarChar(100), input.fileKey)
    .input("ipAddress", sql.NVarChar(64), input.ipAddress)
    .input("userAgent", sql.NVarChar(512), input.userAgent)
    .query(
      `INSERT INTO dbo.patient_identity_documents
         (submission_id, patient_his_id, patient_id, side, content_type, sha256, size_bytes, file_key,
          review_status, submitted_ip_address, submitted_user_agent)
       VALUES (@submissionId, @patientHisId, @patientId, @side, @contentType, @sha256, @sizeBytes, @fileKey,
          'pending', @ipAddress, @userAgent)`,
    );
}

/** Earlier pending submissions for this HIS id; their images are deleted by the caller. */
export async function supersedePending(patientHisId: string, tx: Transaction): Promise<IdentityDocumentRow[]> {
  const result = await request(tx)
    .input("patientHisId", sql.NVarChar(64), patientHisId)
    .query(
      `UPDATE dbo.patient_identity_documents
       SET review_status = 'superseded', file_key = NULL, images_deleted_at = SYSDATETIMEOFFSET()
       OUTPUT ${COLUMNS.split(",").map((c) => `DELETED.${c.trim()}`).join(", ")}
       WHERE patient_his_id = @patientHisId AND review_status = 'pending'`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

export async function countSubmittedSince(patientHisId: string, since: Date): Promise<number> {
  await getPool();
  const result = await request()
    .input("patientHisId", sql.NVarChar(64), patientHisId)
    .input("since", sql.DateTimeOffset, since)
    .query(
      `SELECT COUNT(DISTINCT submission_id) AS total FROM dbo.patient_identity_documents
       WHERE patient_his_id = @patientHisId AND submitted_at >= @since`,
    );
  return Number((result.recordset[0] as { total: number }).total ?? 0);
}

/** Rows of the newest submission that still matters (pending, approved or rejected). */
export async function latestDecisiveSubmission(patientHisId: string): Promise<IdentityDocumentRow[]> {
  await getPool();
  const result = await request()
    .input("patientHisId", sql.NVarChar(64), patientHisId)
    .query(
      `SELECT ${COLUMNS} FROM dbo.patient_identity_documents
       WHERE submission_id = (
         SELECT TOP 1 submission_id FROM dbo.patient_identity_documents
         WHERE patient_his_id = @patientHisId AND review_status IN ('pending', 'approved', 'rejected')
         ORDER BY submitted_at DESC, id DESC
       )`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

/** Records which patient row the submission belongs to once the account exists (display only). */
export async function linkPatient(submissionId: string, patientId: number): Promise<void> {
  await getPool();
  await request()
    .input("submissionId", sql.Char(22), submissionId)
    .input("patientId", sql.Int, patientId)
    .query(
      `UPDATE dbo.patient_identity_documents SET patient_id = @patientId
       WHERE submission_id = @submissionId AND patient_id IS NULL`,
    );
}

export async function listSubmissions(filter: "pending" | "reviewed", limit: number): Promise<IdentityDocumentRow[]> {
  await getPool();
  const where =
    filter === "pending"
      ? `d.review_status = 'pending' AND ${HAS_PORTAL_ACCOUNT}`
      : "d.review_status IN ('approved', 'rejected')";
  const order = filter === "pending" ? "d.submitted_at ASC" : "d.reviewed_at DESC";
  const result = await request()
    .input("limit", sql.Int, limit * 2)
    .query(
      `SELECT TOP (@limit) ${COLUMNS} FROM dbo.patient_identity_documents d
       WHERE ${where}
       ORDER BY ${order}, d.submission_id, d.side`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

export async function findById(id: number): Promise<IdentityDocumentRow | undefined> {
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`SELECT ${COLUMNS} FROM dbo.patient_identity_documents WHERE id = @id`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapRow(row) : undefined;
}

/** Applies one verdict to both sides of a pending, registered submission. */
export async function reviewSubmission(input: {
  submissionId: string;
  decision: "approved" | "rejected";
  reason: string | null;
  reviewerId: number;
  reviewerName: string;
}): Promise<IdentityDocumentRow[]> {
  await getPool();
  const result = await request()
    .input("submissionId", sql.Char(22), input.submissionId)
    .input("decision", sql.VarChar(16), input.decision)
    .input("reason", sql.NVarChar(500), input.reason)
    .input("reviewerId", sql.Int, input.reviewerId)
    .input("reviewerName", sql.NVarChar(200), input.reviewerName)
    .query(
      `UPDATE d
       SET review_status = @decision, review_reason = @reason, reviewed_by_id = @reviewerId,
           reviewed_by_name = @reviewerName, reviewed_at = SYSDATETIMEOFFSET()
       OUTPUT ${COLUMNS.split(",").map((c) => `INSERTED.${c.trim()}`).join(", ")}
       FROM dbo.patient_identity_documents d
       WHERE d.submission_id = @submissionId AND d.review_status = 'pending' AND ${HAS_PORTAL_ACCOUNT}`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

/** Rows whose images are due for deletion under the retention rules. */
export async function listImagesDue(input: {
  approvedBefore: Date;
  rejectedBefore: Date;
  abandonedBefore: Date;
  limit: number;
}): Promise<IdentityDocumentRow[]> {
  await getPool();
  const result = await request()
    .input("approvedBefore", sql.DateTimeOffset, input.approvedBefore)
    .input("rejectedBefore", sql.DateTimeOffset, input.rejectedBefore)
    .input("abandonedBefore", sql.DateTimeOffset, input.abandonedBefore)
    .input("limit", sql.Int, input.limit)
    .query(
      `SELECT TOP (@limit) ${COLUMNS} FROM dbo.patient_identity_documents d
       WHERE d.file_key IS NOT NULL AND (
         (d.review_status = 'approved' AND d.reviewed_at < @approvedBefore)
         OR (d.review_status = 'rejected' AND d.reviewed_at < @rejectedBefore)
         OR (d.review_status = 'pending' AND d.submitted_at < @abandonedBefore AND NOT ${HAS_PORTAL_ACCOUNT})
       )
       ORDER BY d.id`,
    );
  return (result.recordset as Record<string, unknown>[]).map(mapRow);
}

/** Deletes the image reference; abandoned registrations become `expired`, verdicts are kept. */
export async function markImageDeleted(id: number): Promise<void> {
  await getPool();
  await request()
    .input("id", sql.Int, id)
    .query(
      `UPDATE dbo.patient_identity_documents
       SET file_key = NULL, images_deleted_at = SYSDATETIMEOFFSET(),
           review_status = CASE WHEN review_status = 'pending' THEN 'expired' ELSE review_status END
       WHERE id = @id`,
    );
}
