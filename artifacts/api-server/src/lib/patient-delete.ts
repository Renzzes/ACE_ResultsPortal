import {
  deleteStoredFile,
  patientDeletionRepo,
  withTransaction,
  type DeletionCounts,
} from "@workspace/db";
import { logger } from "./logger";
import { identityCaptureStore } from "./identity-capture";
import { identityDocumentStore } from "./identity-documents";

/** The operator must type this word; the client cannot substitute anything else. */
export const PATIENT_DELETE_CONFIRMATION = "CONFIRM";
export const PATIENT_DELETE_MAX_IDS = 50;

export type PatientOutcome = {
  patientId: number;
  patientHisId: string;
  status: "deleted" | "skipped" | "failed";
  reason?: string;
  counts?: DeletionCounts;
};

export type PatientDeleteResult = {
  deleted: PatientOutcome[];
  skipped: PatientOutcome[];
  failed: PatientOutcome[];
};

export type DeleteBodyParse = { ok: true; patientIds: number[] } | { ok: false; error: string };

/** Accepts only a JSON array of positive integers. Never accepts "*" or an implicit "all". */
export function parsePatientDeleteBody(body: unknown, confirmation?: string): DeleteBodyParse {
  const raw = (body as { patientIds?: unknown } | undefined)?.patientIds;
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "Select at least one patient account" };
  }
  if (raw.length > PATIENT_DELETE_MAX_IDS) {
    return { ok: false, error: `At most ${PATIENT_DELETE_MAX_IDS} patients can be deleted at once` };
  }
  const patientIds: number[] = [];
  for (const value of raw) {
    const id = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      return { ok: false, error: "Patient IDs must be whole numbers" };
    }
    if (!patientIds.includes(id)) patientIds.push(id);
  }
  const expected = confirmation ?? PATIENT_DELETE_CONFIRMATION;
  if ((body as { confirm?: unknown } | undefined)?.confirm !== expected) {
    return { ok: false, error: `Type ${expected} to confirm` };
  }
  return { ok: true, patientIds };
}

async function removeResultFiles(fileNames: string[]): Promise<void> {
  for (const fileName of fileNames) {
    try {
      deleteStoredFile(fileName);
    } catch (err) {
      logger.error({ err, fileName }, "Result file removal failed after patient account delete");
    }
  }
}

/**
 * Deletes the portal login but keeps dbo.patients and every clinical record.
 * Each patient runs in its own transaction so one failure cannot roll back a batch.
 */
export async function deletePatientPortalAccounts(patientIds: number[]): Promise<PatientDeleteResult> {
  const outcome: PatientDeleteResult = { deleted: [], skipped: [], failed: [] };

  for (const patientId of patientIds) {
    try {
      const work = await withTransaction(async (tx) => {
        const snapshot = await patientDeletionRepo.snapshotPatient(patientId, tx);
        if (!snapshot) return { kind: "missing" as const };
        if (snapshot.portalUserId == null) {
          return { kind: "no-account" as const, patientHisId: snapshot.patientHisId };
        }
        const removed = await patientDeletionRepo.deletePortalAccount(
          { portalUserId: snapshot.portalUserId },
          tx,
        );
        return {
          kind: "deleted" as const,
          patientHisId: snapshot.patientHisId,
          counts: removed.counts,
        };
      });

      if (work.kind === "missing") {
        outcome.skipped.push({
          patientId,
          patientHisId: "—",
          status: "skipped",
          reason: "Patient not found",
        });
        continue;
      }
      if (work.kind === "no-account") {
        outcome.skipped.push({
          patientId,
          patientHisId: work.patientHisId,
          status: "skipped",
          reason: "No portal account to delete",
        });
        continue;
      }
      outcome.deleted.push({
        patientId,
        patientHisId: work.patientHisId,
        status: "deleted",
        counts: work.counts,
      });
    } catch (err) {
      logger.error({ err, patientId }, "Patient portal account delete failed");
      outcome.failed.push({
        patientId,
        patientHisId: "—",
        status: "failed",
        reason: "Could not delete this account. Check the patient's linked records and try again.",
      });
    }
  }

  return outcome;
}

/**
 * Irreversible: removes results, conversations, notes, support requests, identity evidence,
 * the portal login and finally the patient row. Files are unlinked only after the row
 * deletion commits, so a rollback never destroys readable evidence.
 */
export async function deletePatientClinicalRecords(patientIds: number[]): Promise<PatientDeleteResult> {
  const outcome: PatientDeleteResult = { deleted: [], skipped: [], failed: [] };

  for (const patientId of patientIds) {
    try {
      const work = await withTransaction(async (tx) => {
        const snapshot = await patientDeletionRepo.snapshotPatient(patientId, tx);
        if (!snapshot) return null;
        const removed = await patientDeletionRepo.deleteClinicalRecord(
          {
            patientId: snapshot.id,
            patientHisId: snapshot.patientHisId,
            portalUserId: snapshot.portalUserId,
          },
          tx,
        );
        return { patientHisId: snapshot.patientHisId, removed };
      });

      if (!work) {
        outcome.skipped.push({
          patientId,
          patientHisId: "—",
          status: "skipped",
          reason: "Patient not found",
        });
        continue;
      }

      await removeResultFiles(work.removed.resultFiles);
      for (const key of work.removed.captureFiles) identityCaptureStore.remove(key);
      for (const key of work.removed.documentFiles) identityDocumentStore.remove(key);

      outcome.deleted.push({
        patientId,
        patientHisId: work.patientHisId,
        status: "deleted",
        counts: work.removed.counts,
      });
    } catch (err) {
      logger.error({ err, patientId }, "Patient clinical record delete failed");
      outcome.failed.push({
        patientId,
        patientHisId: "—",
        status: "failed",
        reason: "Could not delete this record. Nothing was removed for this patient.",
      });
    }
  }

  return outcome;
}
