import { patientPhysiciansRepo, resultPhysiciansRepo } from "@workspace/db";

export type PhysicianPatientAccess = "care_team" | "result_assignment" | "none";

export type PhysicianPatientAccessDeps = {
  findCareTeamAssignment: (patientId: number, physicianId: number) => Promise<unknown>;
  hasActiveResultAssignment: (patientId: number, physicianId: number) => Promise<boolean>;
};

const defaultDeps: PhysicianPatientAccessDeps = {
  findCareTeamAssignment: (patientId, physicianId) =>
    patientPhysiciansRepo.findAssignment(patientId, physicianId),
  hasActiveResultAssignment: (patientId, physicianId) =>
    resultPhysiciansRepo.hasActiveAssignmentForPatient(patientId, physicianId),
};

/**
 * Same rule as the physician "My Patients" list: care team, or assigned to one of the
 * patient's non-archived results. Result-only access must still be filtered per result.
 */
export async function resolvePhysicianPatientAccess(
  patientId: number,
  physicianId: number,
  deps: PhysicianPatientAccessDeps = defaultDeps,
): Promise<PhysicianPatientAccess> {
  if (await deps.findCareTeamAssignment(patientId, physicianId)) return "care_team";
  if (await deps.hasActiveResultAssignment(patientId, physicianId)) return "result_assignment";
  return "none";
}
