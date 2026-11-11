import { authSessionsRepo } from "@workspace/db";
import type { AuthSession, AuthSessionOrigin } from "@workspace/db";
import type { Request } from "express";
import {
  REFRESH_COOKIE_MAX_AGE_MS,
  generateRefreshSecret,
  generateSessionPublicId,
  hashRefreshToken,
  type PortalChannel,
} from "./auth";
import { clientIp, clientUserAgent } from "./client-ip";

export interface IssuedAuthSession {
  session: AuthSession;
  publicId: string;
  refreshSecret: string;
  expiresAt: Date;
}

export function requestSessionOrigin(req: Pick<Request, "headers" | "socket">): AuthSessionOrigin {
  return { ipAddress: clientIp(req), userAgent: clientUserAgent(req) };
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const number = "number" in err ? Number((err as { number?: unknown }).number) : Number.NaN;
  return number === 2601 || number === 2627;
}

/** Inserts one new auth_sessions row. public_id is retried only if the unique index collides. */
export async function issueAuthSession(input: {
  userId: number;
  portal: PortalChannel;
  origin: AuthSessionOrigin;
}): Promise<IssuedAuthSession> {
  const refreshSecret = generateRefreshSecret();
  const refreshTokenHash = hashRefreshToken(refreshSecret);
  const expiresAt = new Date(Date.now() + REFRESH_COOKIE_MAX_AGE_MS);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const publicId = generateSessionPublicId();
    try {
      const session = await authSessionsRepo.insertSession({
        userId: input.userId,
        refreshTokenHash,
        expiresAt,
        publicId,
        portal: input.portal,
        origin: input.origin,
      });
      return { session, publicId, refreshSecret, expiresAt };
    } catch (err) {
      if (!isUniqueViolation(err) || attempt === 2) throw err;
    }
  }

  throw new Error("Unable to allocate a session id");
}
