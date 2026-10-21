/**
 * Patient Portal Assigned Doctors / Staff Patients directory enrichment:
 * union of care-team (patient_physicians) and physicians linked via
 * non-archived result_physicians. Ensures historical result-only assignments
 * appear before care-team sync ran.
 *
 * Directory list uses the batched helper (2–3 queries per page). Portal detail
 * uses the single-patient entry point with the same merge semantics.
 */
import { patientsRepo, resultPhysiciansRepo, usersRepo } from "@workspace/db";
import { physicianName } from "./formatters";

export type PortalAssignedDoctorRow = {
  id: number;
  name: string;
  assignedAt: string;
};

export type DirectoryAssignedPhysician = {
  id: number;
  name: string;
};

type CareTeamInput = {
  id: number;
  firstName: string;
  lastName: string;
  assignedAt: Date;
};

type UserInput = {
  id: number;
  firstName: string;
  lastName: string;
  isActive: boolean;
  role: string;
};

/**
 * Pure merge — care team always included; result-only physicians included when
 * active and role === physician. Deduped by physician id. Sorted like portal
 * (care-team assignedAt, result-only at epoch so they sort first when historical).
 */
export function buildAssignedPhysicianUnion(input: {
  careTeam: CareTeamInput[];
  resultOnlyUsers: UserInput[];
}): PortalAssignedDoctorRow[] {
  const byId = new Map<number, PortalAssignedDoctorRow>();

  for (const row of input.careTeam) {
    byId.set(row.id, {
      id: row.id,
      name: physicianName(row.lastName, row.firstName),
      assignedAt: row.assignedAt.toISOString(),
    });
  }

  for (const user of input.resultOnlyUsers) {
    if (byId.has(user.id)) continue;
    if (!user.isActive || user.role !== "physician") continue;
    byId.set(user.id, {
      id: user.id,
      name: physicianName(user.lastName, user.firstName),
      assignedAt: new Date(0).toISOString(),
    });
  }

  return [...byId.values()].sort(
    (a, b) => new Date(a.assignedAt).getTime() - new Date(b.assignedAt).getTime(),
  );
}

export async function listPortalAssignedDoctors(patientId: number): Promise<PortalAssignedDoctorRow[]> {
  const careTeam = await patientsRepo.listAssignedPhysicians(patientId);
  const resultPhysicianIds = await resultPhysiciansRepo.listPhysicianIdsForPatient(patientId);
  const careIds = new Set(careTeam.map((row) => row.id));
  const missingIds = resultPhysicianIds.filter((id) => !careIds.has(id));
  const resultOnlyUsers =
    missingIds.length > 0 ? await usersRepo.findUsersByIds(missingIds) : [];

  return buildAssignedPhysicianUnion({
    careTeam,
    resultOnlyUsers,
  });
}

/**
 * Batched enrichment for GET /patients (and similar directory pages).
 * Queries: care-team batch + result-physician batch + at most one users lookup.
 */
export async function listDirectoryAssignedPhysiciansForPatients(
  patientIds: number[],
): Promise<Map<number, DirectoryAssignedPhysician[]>> {
  const out = new Map<number, DirectoryAssignedPhysician[]>();
  if (patientIds.length === 0) return out;

  const [careByPatient, resultIdsByPatient] = await Promise.all([
    patientsRepo.listAssignedPhysiciansForPatients(patientIds),
    resultPhysiciansRepo.listPhysicianIdsForPatients(patientIds),
  ]);

  const missingIds = new Set<number>();
  for (const patientId of patientIds) {
    const careIds = new Set((careByPatient.get(patientId) ?? []).map((row) => row.id));
    for (const physicianId of resultIdsByPatient.get(patientId) ?? []) {
      if (!careIds.has(physicianId)) missingIds.add(physicianId);
    }
  }

  const users =
    missingIds.size > 0 ? await usersRepo.findUsersByIds([...missingIds]) : [];
  const usersById = new Map(users.map((user) => [user.id, user]));

  for (const patientId of patientIds) {
    const careTeam = careByPatient.get(patientId) ?? [];
    const careIds = new Set(careTeam.map((row) => row.id));
    const resultOnlyUsers = (resultIdsByPatient.get(patientId) ?? [])
      .filter((id) => !careIds.has(id))
      .map((id) => usersById.get(id))
      .filter((user): user is NonNullable<typeof user> => user != null);

    const union = buildAssignedPhysicianUnion({ careTeam, resultOnlyUsers });
    out.set(
      patientId,
      union.map(({ id, name }) => ({ id, name })),
    );
  }

  return out;
}
