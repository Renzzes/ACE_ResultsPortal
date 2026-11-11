import {
  DOWNLOAD_TOKEN_TTL_MS,
  PORTAL_RESULT_UNLOCK_TTL_MS,
  generateResultGrantId,
  signPortalResultUnlockToken,
} from "./auth";

/**
 * Live result unlock grants, held in this process only.
 *
 * A grant is minted when the patient's access code matches (POST /portal/verify). Every
 * document read checks the grant here as well as its signature, so the server can refuse a
 * grant that is expired, was locked by the patient or by sign-out, or was minted before the
 * service restarted. A restart therefore relocks every document: patients re-enter the code.
 * That is the intended failure direction for a single-instance service.
 */

export interface ResultGrant {
  grantId: string;
  patientId: number;
  resultId: number;
  sessionPublicId: string | null;
  issuedAt: number;
  expiresAt: number;
}

/** Upper bound on held grants; expired ones are pruned first, then the oldest. */
const MAX_LIVE_GRANTS = 20_000;

const grants = new Map<string, ResultGrant>();
let clock: () => number = () => Date.now();

export function setResultGrantClock(next: (() => number) | null): void {
  clock = next ?? (() => Date.now());
}

export function clearResultGrants(): void {
  grants.clear();
}

function prune(now: number): void {
  for (const [id, grant] of grants) {
    if (grant.expiresAt <= now) grants.delete(id);
  }
  while (grants.size >= MAX_LIVE_GRANTS) {
    const oldest = grants.keys().next().value;
    if (oldest === undefined) break;
    grants.delete(oldest);
  }
}

export function issueResultGrant(input: {
  patientId: number;
  resultId: number;
  sessionPublicId: string | null;
}): { grant: ResultGrant; unlockToken: string } {
  const now = clock();
  prune(now);
  const grant: ResultGrant = {
    grantId: generateResultGrantId(),
    patientId: input.patientId,
    resultId: input.resultId,
    sessionPublicId: input.sessionPublicId,
    issuedAt: now,
    expiresAt: now + PORTAL_RESULT_UNLOCK_TTL_MS,
  };
  grants.set(grant.grantId, grant);
  const unlockToken = signPortalResultUnlockToken(grant, new Date(grant.expiresAt));
  return { grant, unlockToken };
}

export function liveResultGrant(grantId: string): ResultGrant | null {
  const grant = grants.get(grantId);
  if (!grant) return null;
  if (grant.expiresAt <= clock()) {
    grants.delete(grantId);
    return null;
  }
  return grant;
}

/** A download URL never outlives the grant it was minted from. */
export function downloadExpiryForGrant(grant: ResultGrant): Date {
  return new Date(Math.min(clock() + DOWNLOAD_TOKEN_TTL_MS, grant.expiresAt));
}

/** One unlock, one view: the grant ends the moment its document bytes are served. */
export function consumeResultGrant(grantId: string): boolean {
  return grants.delete(grantId);
}

export function revokeResultGrantsForSession(sessionPublicId: string): number {
  let revoked = 0;
  for (const [id, grant] of grants) {
    if (grant.sessionPublicId === sessionPublicId) {
      grants.delete(id);
      revoked += 1;
    }
  }
  return revoked;
}

export function revokeResultGrantsForPatient(patientId: number): number {
  let revoked = 0;
  for (const [id, grant] of grants) {
    if (grant.patientId === patientId) {
      grants.delete(id);
      revoked += 1;
    }
  }
  return revoked;
}
