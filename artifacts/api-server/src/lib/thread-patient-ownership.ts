/**
 * Message-thread patient ownership rules for result-comment publication.
 * Never reassign a thread that already belongs to a different patient.
 */

export type ThreadPatientRepair =
  | { ok: true; action: "none" | "set_null_patient" }
  | { ok: false; reason: "thread_patient_conflict" };

/**
 * Decide whether a reused open thread may receive a result comment for targetPatientId.
 */
export function resolveThreadPatientRepair(
  existingPatientId: number | null | undefined,
  targetPatientId: number,
): ThreadPatientRepair {
  if (existingPatientId == null) {
    return { ok: true, action: "set_null_patient" };
  }
  if (Number(existingPatientId) === Number(targetPatientId)) {
    return { ok: true, action: "none" };
  }
  return { ok: false, reason: "thread_patient_conflict" };
}
