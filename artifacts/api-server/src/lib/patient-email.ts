import { patientsRepo, usersRepo, type Patient } from "@workspace/db";

/**
 * One email per patient: dbo.patients.email (what staff see) and the portal login's
 * dbo.users.email always hold the same address. Staff edits write both through
 * patientsRepo.updateContactWithPortalLogin; this guards against taking another person's.
 */
export const PATIENT_EMAIL_TAKEN_ERROR = "That email address is already used by another patient or account.";

export async function patientEmailTaken(
  patient: Pick<Patient, "id" | "email" | "portalUserId">,
  email: string,
): Promise<boolean> {
  if (email === (patient.email ?? "").trim().toLowerCase()) return false;
  const [otherPatient, otherUser] = await Promise.all([
    patientsRepo.findPatientByEmail(email),
    usersRepo.findUserByEmail(email),
  ]);
  return Boolean(
    (otherPatient && otherPatient.id !== patient.id) || (otherUser && otherUser.id !== patient.portalUserId),
  );
}
