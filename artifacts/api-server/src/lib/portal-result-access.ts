import type { Request } from "express";
import { verifyPortalDownloadToken, verifyPortalResultUnlockToken } from "./auth";
import { liveResultGrant, type ResultGrant } from "./result-grants";

/**
 * Patient document routes accept exactly one credential: the unlock grant minted by
 * POST /portal/verify. The access code itself is compared (bcrypt) only on that endpoint.
 */
export const PORTAL_RESULT_UNLOCK_HEADER = "x-portal-result-unlock";

export const RESULTS_ACCESS_REQUIRED_ERROR = "Access code required to view this document.";
export const RESULTS_ACCESS_INVALID_ERROR = "Invalid access code for this document.";
export const UNLOCK_EXPIRED_ERROR =
  "Your access to this document has ended. Enter the access code again to open it.";
export const FILE_MISSING_ERROR = "This document file is temporarily unavailable. Contact hospital staff.";
export const DOWNLOAD_TOKEN_INVALID_ERROR = "This download link is invalid or has expired. Unlock the document again.";

export type PortalGrantRefusal = "RESULTS_LOCKED" | "UNLOCK_EXPIRED";

export type PortalGrantCheck =
  | { ok: true; grant: ResultGrant }
  | { ok: false; code: PortalGrantRefusal; error: string };

const LOCKED: PortalGrantCheck = { ok: false, code: "RESULTS_LOCKED", error: RESULTS_ACCESS_REQUIRED_ERROR };
const EXPIRED: PortalGrantCheck = { ok: false, code: "UNLOCK_EXPIRED", error: UNLOCK_EXPIRED_ERROR };

/**
 * RESULTS_LOCKED: no grant, or a grant for someone or something else.
 * UNLOCK_EXPIRED: a grant this caller once held that is no longer live (time, sign-out,
 * explicit lock, or service restart). The portal answers both by showing the code prompt.
 */
export function authorizePortalResultGrant(
  req: Pick<Request, "headers">,
  resultId: number,
  portalUser: { patientId: number; sessionPublicId?: string },
): PortalGrantCheck {
  const header = req.headers[PORTAL_RESULT_UNLOCK_HEADER];
  const token = typeof header === "string" ? header.trim() : "";
  if (!token) return LOCKED;

  const claims = verifyPortalResultUnlockToken(token);
  if (!claims) return EXPIRED;
  if (
    claims.patientId !== portalUser.patientId ||
    claims.resultId !== resultId ||
    claims.sessionPublicId !== (portalUser.sessionPublicId ?? null)
  ) {
    return LOCKED;
  }

  const grant = liveResultGrant(claims.grantId);
  if (!grant) return EXPIRED;
  if (
    grant.patientId !== claims.patientId ||
    grant.resultId !== claims.resultId ||
    grant.sessionPublicId !== claims.sessionPublicId
  ) {
    return LOCKED;
  }
  return { ok: true, grant };
}

/** GET /portal/file/:token — the bearer URL works only while its grant is live. */
export function authorizePortalFileToken(token: string): { resultId: number; grant: ResultGrant } | null {
  const claims = verifyPortalDownloadToken(token);
  if (!claims) return null;
  const grant = liveResultGrant(claims.grantId);
  if (!grant || grant.patientId !== claims.subjectId || grant.resultId !== claims.resultId) return null;
  return { resultId: claims.resultId, grant };
}
