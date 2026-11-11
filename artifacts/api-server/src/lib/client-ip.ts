import net from "node:net";
import os from "node:os";
import { logger } from "./logger";

/**
 * The only client-IP resolver in the API. Audit rows, rate-limit buckets, session origin
 * and identity evidence all record the value returned by clientIp().
 *
 * Forwarding headers are believed only when the TCP peer is a trusted proxy. By default
 * that is this host itself (loopback plus its own interface addresses), because
 * cloudflared runs on the same machine. A LAN client cannot open a TCP connection that
 * appears to come from this host, so nothing on the LAN can assert a forwarded address.
 */

export const TRUST_PROXY_ADDRESSES_ENV = "TRUST_PROXY_ADDRESSES";
const DEFAULT_TRUSTED_PROXIES = "loopback,local-interfaces";
const USER_AGENT_MAX_LENGTH = 512;

type RequestLike = {
  headers: Record<string, unknown>;
  socket?: { remoteAddress?: string | undefined } | null;
};

let trustedProxies: net.BlockList | null = null;

export function normalizeIp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  if (value.startsWith("[") && value.includes("]")) {
    value = value.slice(1, value.indexOf("]"));
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(value)) {
    value = value.slice(0, value.lastIndexOf(":"));
  }
  if (value.toLowerCase().startsWith("::ffff:") && net.isIPv4(value.slice(7))) {
    value = value.slice(7);
  }
  return net.isIP(value) ? value.toLowerCase() : null;
}

function familyOf(ip: string): "ipv4" | "ipv6" {
  return net.isIPv4(ip) ? "ipv4" : "ipv6";
}

function addEntry(list: net.BlockList, entry: string): boolean {
  if (entry === "loopback") {
    list.addSubnet("127.0.0.0", 8, "ipv4");
    list.addAddress("::1", "ipv6");
    return true;
  }
  if (entry === "local-interfaces") {
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses ?? []) {
        const ip = normalizeIp(address.address.split("%")[0]);
        if (ip) list.addAddress(ip, familyOf(ip));
      }
    }
    return true;
  }
  const [base, prefixRaw] = entry.split("/");
  const ip = normalizeIp(base);
  if (!ip) return false;
  if (prefixRaw === undefined) {
    list.addAddress(ip, familyOf(ip));
    return true;
  }
  const prefix = Number(prefixRaw);
  const max = familyOf(ip) === "ipv4" ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return false;
  list.addSubnet(ip, prefix, familyOf(ip));
  return true;
}

function compileTrustedProxies(): net.BlockList {
  const configured = process.env[TRUST_PROXY_ADDRESSES_ENV]?.trim();
  const source = configured || DEFAULT_TRUSTED_PROXIES;
  const list = new net.BlockList();
  for (const entry of source.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean)) {
    if (!addEntry(list, entry)) {
      logger.error({ entry, key: TRUST_PROXY_ADDRESSES_ENV }, "Ignoring invalid trusted proxy entry");
    }
  }
  return list;
}

/** Forget the compiled proxy list so the next request re-reads TRUST_PROXY_ADDRESSES. */
export function resetClientIpConfig(): void {
  trustedProxies = null;
}

export function isTrustedProxyPeer(address: unknown): boolean {
  const ip = normalizeIp(address);
  if (!ip) return false;
  trustedProxies ??= compileTrustedProxies();
  return trustedProxies.check(ip, familyOf(ip));
}

/** Express `trust proxy` setting: the same predicate, so Express's request IP agrees with clientIp(). */
export function trustProxySetting(address: string): boolean {
  return isTrustedProxyPeer(address);
}

function headerValue(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value.join(",");
  return null;
}

export function socketPeerIp(req: RequestLike): string | null {
  return normalizeIp(req.socket?.remoteAddress);
}

/**
 * 1. Untrusted peer: the peer address; every forwarding header is ignored.
 * 2. Trusted peer: CF-Connecting-IP, which Cloudflare overwrites rather than appends to.
 * 3. Trusted peer without it: the right-most X-Forwarded-For entry that is not itself a
 *    trusted proxy. Client-written entries sit to the left and are never reached.
 * 4. Otherwise the peer address.
 */
export function clientIp(req: RequestLike): string {
  const peer = socketPeerIp(req);
  if (!peer) return "unknown";
  if (!isTrustedProxyPeer(peer)) return peer;

  const cloudflare = normalizeIp(headerValue(req.headers["cf-connecting-ip"]));
  if (cloudflare) return cloudflare;

  const forwarded = headerValue(req.headers["x-forwarded-for"]);
  if (forwarded) {
    const hops = forwarded.split(",");
    for (let i = hops.length - 1; i >= 0; i -= 1) {
      const hop = normalizeIp(hops[i]);
      if (!hop) break;
      if (!isTrustedProxyPeer(hop)) return hop;
    }
  }
  return peer;
}

export function clientUserAgent(req: RequestLike): string | null {
  const value = headerValue(req.headers["user-agent"])?.trim();
  return value ? value.slice(0, USER_AGENT_MAX_LENGTH) : null;
}
