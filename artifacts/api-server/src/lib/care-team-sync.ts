/**
 * When a physician is assigned to a diagnostic result, also ensure they appear
 * on the patient's care team (patient_physicians). This keeps:
 * - Patient Portal Assigned Doctors
 * - Doctor Portal My Patients / Recent Assigned Patients
 * aligned with Staff result-file assignment without inventing a second model.
 *
 * Removing a result assignment does NOT remove the care-team row; staff must
 * use the patient-level physician API for that.
 */
import { patientPhysiciansRepo, type DbTransaction } from "@workspace/db";

export async function ensureCareTeamFromResultAssignment(input: {
  patientId: number;
  physicianIds: readonly number[];
  assignedById: number;
  tx?: DbTransaction;
}): Promise<void> {
  for (const physicianId of input.physicianIds) {
    await patientPhysiciansRepo.ensureAssignment(
      {
        patientId: input.patientId,
        physicianId,
        assignedById: input.assignedById,
      },
      input.tx,
    );
  }
}
