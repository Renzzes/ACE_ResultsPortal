import type { NextFunction, Request, Response } from "express";
import { isTrustedProxyPeer, socketPeerIp } from "../lib/client-ip";
import { logger } from "../lib/logger";

/**
 * Requests are expected to reach the API through the Cloudflare Tunnel, whose connector
 * runs on this host. A request whose TCP peer is anything else came straight from the LAN.
 *
 * observe (default): log what would have been rejected and serve the request.
 * enforce: answer 403 without touching any route.
 */
export const ORIGIN_PEER_GUARD_MODE_ENV = "ORIGIN_PEER_GUARD_MODE";
export type OriginPeerGuardMode = "observe" | "enforce";

const OBSERVE_LOG_INTERVAL_MS = 10 * 60 * 1000;
const OBSERVE_LOG_MAX_PEERS = 1000;
const lastObservedAt = new Map<string, number>();

export function originPeerGuardMode(): OriginPeerGuardMode {
  return process.env[ORIGIN_PEER_GUARD_MODE_ENV]?.trim().toLowerCase() === "enforce" ? "enforce" : "observe";
}

function shouldLogObservation(peer: string, now: number): boolean {
  const last = lastObservedAt.get(peer);
  if (last !== undefined && now - last < OBSERVE_LOG_INTERVAL_MS) return false;
  if (lastObservedAt.size >= OBSERVE_LOG_MAX_PEERS) lastObservedAt.clear();
  lastObservedAt.set(peer, now);
  return true;
}

export function originPeerGuard(req: Request, res: Response, next: NextFunction): void {
  const peer = socketPeerIp(req) ?? "unknown";
  if (isTrustedProxyPeer(peer)) {
    next();
    return;
  }

  const route = { peer, method: req.method, path: req.originalUrl?.split("?")[0] ?? req.path };
  if (originPeerGuardMode() === "enforce") {
    logger.warn(route, "origin_peer_guard_rejected");
    res.status(403).json({
      error: "Direct access to this service is not permitted. Use the ACE Results Portal address.",
      code: "DIRECT_ORIGIN_ACCESS",
    });
    return;
  }

  if (shouldLogObservation(peer, Date.now())) {
    logger.warn({ ...route, mode: "observe", wouldReject: true }, "origin_peer_guard_observed");
  }
  next();
}
