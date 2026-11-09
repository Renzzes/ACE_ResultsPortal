import { authSessionsRepo, usersRepo } from "@workspace/db";
import { hashPassword, maskEmail } from "./auth";
import { resolvePatientPortalEmail } from "./formatters";
import { logger } from "./logger";
import { isPortalEmailConfigured, sendPortalEmail } from "./portal-email";
import { generateTemporaryPassword, tempPasswordTtlHours } from "./patient-support";

/** Wording kept identical to the acknowledgement the Account Recovery page already shows. */
export const DOCTOR_RECOVERY_ACK_MESSAGE =
  "If these details match a physician account, the appropriate support team will process the request.";

export type DoctorRecoveryOutcome =
  | { kind: "emailed"; userId: number; username: string; maskedEmail: string }
  | { kind: "no_match" }
  | { kind: "email_unavailable"; userId: number };

function parseDoctorRecoveryInput(body: unknown): { email: string; username: string } | null {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  const username = typeof data.username === "string" ? data.username.trim() : "";
  if (!email || email.length > 255) return null;
  if (!username || username.length > 64) return null;
  if (typeof data.password === "string" || typeof data.newPassword === "string") return null;
  return { email, username };
}

/**
 * Account Recovery for a doctor: a physician account whose stored email matches the
 * submitted pair gets a temporary password by email, and must set a new one at next
 * sign-in. Never reveals whether an account exists — callers always answer 202.
 */
export async function issueDoctorTemporaryPassword(body: unknown): Promise<DoctorRecoveryOutcome> {
  const input = parseDoctorRecoveryInput(body);
  if (!input) return { kind: "no_match" };

  const user = await usersRepo.findUserByUsername(input.username);
  if (!user || !user.isActive || user.role !== "physician") {
    return { kind: "no_match" };
  }

  const accountEmail = resolvePatientPortalEmail(user.email);
  if (!accountEmail || accountEmail !== input.email) {
    return { kind: "no_match" };
  }

  if (!isPortalEmailConfigured()) {
    logger.warn({ userId: user.id }, "doctor_recovery_email_not_configured");
    return { kind: "email_unavailable", userId: user.id };
  }

  const temporaryPassword = generateTemporaryPassword();

  // Emailed before the hash changes: a delivery failure must never lock the doctor out.
  const sent = await sendPortalEmail(
    accountEmail,
    "ACE Medical Center Cebu — Temporary Doctor Portal password",
    [
      `A temporary password was issued for your Doctor Portal account "${user.username}".`,
      "",
      `Temporary password: ${temporaryPassword}`,
      "",
      `This password expires in ${tempPasswordTtlHours()} hour(s).`,
      "Sign in with your doctor username and this temporary password.",
      "You must set a new password immediately after signing in.",
      "",
      "If you did not request this, contact ACE Medical Center Cebu IT immediately.",
    ].join("\n"),
  );

  if (!sent) {
    logger.warn({ userId: user.id }, "doctor_recovery_email_delivery_failed");
    return { kind: "email_unavailable", userId: user.id };
  }

  const passwordHash = await hashPassword(temporaryPassword);
  const expiresAt = new Date(Date.now() + tempPasswordTtlHours() * 60 * 60 * 1000);
  try {
    const updated = await usersRepo.setUserPassword(user.id, passwordHash, true, {
      mustChangePassword: true,
      passwordExpiresAt: expiresAt,
    });
    if (!updated) throw new Error("password_update_failed");
    await authSessionsRepo.revokeAllForUser(user.id);
  } catch (err) {
    logger.error({ err, userId: user.id }, "doctor_recovery_password_persist_failed");
    return { kind: "no_match" };
  }

  logger.info({ userId: user.id, email: maskEmail(accountEmail) }, "doctor_recovery_password_emailed");
  return { kind: "emailed", userId: user.id, username: user.username, maskedEmail: maskEmail(accountEmail) };
}
