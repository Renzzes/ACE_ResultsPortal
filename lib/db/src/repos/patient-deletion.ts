import type { Transaction } from "mssql";
import { getPool, request, sql } from "../pool";

/**
 * Hard-delete order is dictated by the FK graph, not by convenience. Verified against
 * the live schema: dbo.results, patient_physicians, message_threads,
 * physician_patient_notes and patient_support_requests.matched_patient_id are all
 * NO_ACTION against dbo.patients, so they must go before the patient row.
 * Entries are [table, join column].
 */
const PATIENT_CHILD_FK_ORDER: ReadonlyArray<readonly [string, string]> = [
  ["dbo.results", "patient_id"],
  ["dbo.message_threads", "patient_id"],
  ["dbo.physician_patient_notes", "patient_id"],
  ["dbo.patient_support_requests", "matched_patient_id"],
  ["dbo.identity_captures", "patient_id"],
  ["dbo.patient_identity_documents", "patient_id"],
  ["dbo.patient_physicians", "patient_id"],
];

/** NO_ACTION children of dbo.users that belong to a patient portal login. */
const PORTAL_USER_CHILD_FK_ORDER: ReadonlyArray<readonly [string, string]> = [
  ["dbo.messages", "sender_user_id"],
  ["dbo.message_participants", "user_id"],
  ["dbo.message_threads", "created_by_id"],
  ["dbo.notifications", "recipient_user_id"],
  ["dbo.auth_sessions", "user_id"],
];

export type DeletionCounts = Record<string, number>;

export type PatientSnapshot = {
  id: number;
  patientHisId: string;
  portalUserId: number | null;
  resultCount: number;
};

export type ClinicalDeleteResult = {
  counts: DeletionCounts;
  /** dbo.results.file_name keys, still needed to remove the bytes from disk. */
  resultFiles: string[];
  /** Sealed-evidence file_key values, kept apart because each store has its own root. */
  captureFiles: string[];
  documentFiles: string[];
};

export async function snapshotPatient(patientId: number, tx?: Transaction): Promise<PatientSnapshot | null> {
  if (!tx) await getPool();
  const result = await request(tx)
    .input("patientId", sql.Int, patientId)
    .query(`
      SELECT p.id, p.patient_his_id, p.portal_user_id,
             (SELECT COUNT(*) FROM dbo.results r WHERE r.patient_id = p.id) AS result_count
      FROM dbo.patients p
      WHERE p.id = @patientId
    `);
  const row = result.recordset[0] as
    | { id: number; patient_his_id: string; portal_user_id: number | null; result_count: number }
    | undefined;
  if (!row) return null;
  return {
    id: Number(row.id),
    patientHisId: String(row.patient_his_id),
    portalUserId: row.portal_user_id == null ? null : Number(row.portal_user_id),
    resultCount: Number(row.result_count ?? 0),
  };
}

/**
 * Removes the portal login: sessions, the patient's own messages and notifications, the
 * threads they created, then the users row. The dbo.patients row and all clinical data
 * stay; the login is detached from every patient that still points at it.
 */
export async function deletePortalAccount(
  input: { portalUserId: number },
  tx: Transaction,
): Promise<{ counts: DeletionCounts; unlinkedPatients: number }> {
  const counts: DeletionCounts = {};
  for (const [table, column] of PORTAL_USER_CHILD_FK_ORDER) {
    const result = await request(tx)
      .input("userId", sql.Int, input.portalUserId)
      .query(`DELETE FROM ${table} WHERE ${column} = @userId`);
    counts[table] = result.rowsAffected.reduce((sum, n) => sum + n, 0);
  }

  // Any patient still pointing at this login must be detached before the user row goes.
  const unlink = await request(tx)
    .input("userId", sql.Int, input.portalUserId)
    .query(
      `UPDATE dbo.patients SET portal_user_id = NULL, updated_at = SYSDATETIMEOFFSET() WHERE portal_user_id = @userId`,
    );

  const user = await request(tx)
    .input("userId", sql.Int, input.portalUserId)
    .query(`DELETE FROM dbo.users WHERE id = @userId AND role = 'patient'`);

  counts["dbo.users"] = user.rowsAffected.reduce((sum, n) => sum + n, 0);
  if (counts["dbo.users"] === 0) {
    throw new Error(`Portal account ${input.portalUserId} is not a patient-role login.`);
  }

  return { counts, unlinkedPatients: unlink.rowsAffected.reduce((sum, n) => sum + n, 0) };
}

/**
 * Removes the whole clinical record: results (and their file references), conversations,
 * notes, support requests, identity evidence, care team and finally the patient row.
 * Irreversible — the caller removes the returned files after commit.
 */
export async function deleteClinicalRecord(
  input: { patientId: number; patientHisId: string; portalUserId: number | null },
  tx: Transaction,
): Promise<ClinicalDeleteResult> {
  const fileRows = await request(tx)
    .input("patientId", sql.Int, input.patientId)
    .query(`SELECT id, file_name FROM dbo.results WHERE patient_id = @patientId`);
  const resultFiles = (fileRows.recordset as Array<{ file_name: string | null }>)
    .map((row) => row.file_name)
    .filter((name): name is string => Boolean(name && name.trim()));

  const captureRows = await request(tx)
    .input("patientId", sql.Int, input.patientId)
    .input("patientHisId", sql.NVarChar(64), input.patientHisId)
    .query(`
      SELECT file_key FROM dbo.identity_captures
      WHERE patient_id = @patientId OR (patient_his_id IS NOT NULL AND patient_his_id = @patientHisId)
    `);
  const documentRows = await request(tx)
    .input("patientId", sql.Int, input.patientId)
    .input("patientHisId", sql.NVarChar(64), input.patientHisId)
    .query(`
      SELECT file_key FROM dbo.patient_identity_documents
      WHERE patient_id = @patientId OR (patient_his_id IS NOT NULL AND patient_his_id = @patientHisId)
    `);
  const captureFiles = keysOf(captureRows.recordset);
  const documentFiles = keysOf(documentRows.recordset);

  // Evidence rows are also matched by HIS id, which a patient can reach again after a
  // self-registration; delete by both keys so nothing of this person is left behind.
  const counts: DeletionCounts = {};
  for (const [table, column] of PATIENT_CHILD_FK_ORDER) {
    const byId = await request(tx)
      .input("patientId", sql.Int, input.patientId)
      .query(`DELETE FROM ${table} WHERE ${column} = @patientId`);
    let byHis = 0;
    if (table === "dbo.identity_captures" || table === "dbo.patient_identity_documents") {
      const hisScoped = await request(tx)
        .input("patientHisId", sql.NVarChar(64), input.patientHisId)
        .query(`DELETE FROM ${table} WHERE patient_his_id IS NOT NULL AND patient_his_id = @patientHisId`);
      byHis = hisScoped.rowsAffected.reduce((sum, n) => sum + n, 0);
    }
    counts[table] = byId.rowsAffected.reduce((sum, n) => sum + n, 0) + byHis;
  }

  if (input.portalUserId != null) {
    const account = await deletePortalAccount({ portalUserId: input.portalUserId }, tx);
    Object.assign(counts, { "portal account": account.counts["dbo.users"] ?? 0 });
  }

  const patient = await request(tx)
    .input("patientId", sql.Int, input.patientId)
    .query(`DELETE FROM dbo.patients WHERE id = @patientId`);
  counts["dbo.patients"] = patient.rowsAffected.reduce((sum, n) => sum + n, 0);
  if (counts["dbo.patients"] === 0) {
    throw new Error(`Patient ${input.patientId} could not be deleted.`);
  }

  return { counts, resultFiles, captureFiles, documentFiles };
}

function keysOf(recordset: unknown): string[] {
  return (recordset as Array<{ file_key: string | null }>)
    .map((row) => row.file_key)
    .filter((key): key is string => Boolean(key && key.trim()));
}
