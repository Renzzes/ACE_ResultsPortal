import type { Request } from "express";
import type { ResultRow } from "@workspace/db";
import { verifyPortalResultUnlockToken } from "./auth";
import { verifyResultAccessCode } from "./result-access-code";

export const PORTAL_ACCESS_CODE_HEADER = "x-portal-access-code";
export const PORTAL_RESULT_UNLOCK_HEADER = "x-portal-result-unlock";

export const RESULTS_ACCESS_REQUIRED_ERROR = "Access code required to view this document.";
export const RESULTS_ACCESS_INVALID_ERROR = "Invalid access code for this document.";
export const FILE_MISSING_ERROR = "This document file is temporarily unavailable. Contact hospital staff.";
export const DOWNLOAD_TOKEN_INVALID_ERROR = "This download link is invalid or has expired. Unlock the document again.";

/**
 * Authorize a portal download for a specific result.
 * Accepts either:
 * - X-Portal-Access-Code matching the result hash, or
 * - X-Portal-Result-Unlock short-lived grant from POST /portal/verify (bound to patient + result).
 */
export async function verifyPortalResultAccessCode(
  req: Request,
  result: Pick<ResultRow, "id" | "accessCodeHash">,
  patientId: number,
): Promise<boolean> {
  const unlockHeader = req.headers[PORTAL_RESULT_UNLOCK_HEADER];
  const unlockToken = typeof unlockHeader === "string" ? unlockHeader.trim() : "";
  if (unlockToken) {
    const grant = verifyPortalResultUnlockToken(unlockToken);
    if (
      grant &&
      grant.patientId === patientId &&
      grant.resultId === result.id
    ) {
      return true;
    }
  }

  const header = req.headers[PORTAL_ACCESS_CODE_HEADER];
  const accessCode = typeof header === "string" ? header.trim() : "";
  if (!accessCode) return false;
  return verifyResultAccessCode(result, accessCode);
}

/** @deprecated Patient-level unlock is retired; use verifyPortalResultAccessCode. */
export async function verifyPortalResultsAccessCode(
  req: Request,
  _patient: { accessCodeHash?: string | null },
): Promise<boolean> {
  void req;
  void _patient;
  return false;
}
