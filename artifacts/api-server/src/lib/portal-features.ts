import type { RequestHandler } from "express";
import { portalSettingsRepo } from "@workspace/db";
import { logger } from "./logger";

/**
 * Hospital-wide patient-portal switches (Admin → Roles & Permissions → Patient portal).
 * Read on every patient Messages request, so the value is cached briefly; an admin change on
 * this server takes effect at once.
 */
const CACHE_MS = 30_000;
let cached: { value: boolean; at: number } | null = null;

export const PORTAL_MESSAGES_DISABLED = {
  error: "Messages are not available in the patient portal. Please contact ACE Medical Center Cebu directly.",
  code: "PORTAL_MESSAGES_DISABLED",
};

export async function patientMessagesEnabled(now = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  try {
    const value = await portalSettingsRepo.getSetting("patient_messages_enabled");
    cached = { value, at: now };
    return value;
  } catch (err) {
    logger.error({ err }, "portal_setting_read_failed");
    return cached?.value ?? true;
  }
}

/** Mounted in front of every patient Messages route. */
export function portalMessagesGate(isEnabled: () => Promise<boolean> = () => patientMessagesEnabled()): RequestHandler {
  return async (_req, res, next): Promise<void> => {
    if (!(await isEnabled())) {
      res.status(403).json(PORTAL_MESSAGES_DISABLED);
      return;
    }
    next();
  };
}

export async function setPatientMessagesEnabled(enabled: boolean, by: { id: number; name: string }): Promise<void> {
  await portalSettingsRepo.setSetting("patient_messages_enabled", enabled, by);
  cached = { value: enabled, at: Date.now() };
}
