/**
 * Workstream 1: every recorded IP is trustworthy and forged forwarding headers can neither
 * falsify an audit row nor open a fresh rate-limit bucket.
 *
 * Real HTTP over loopback. Loopback is a trusted proxy by default (cloudflared runs on this
 * host), so plain requests here look exactly like tunnel traffic. Setting
 * TRUST_PROXY_ADDRESSES to an unrelated address turns the same requests into a direct LAN
 * peer. No database, mail or patient data.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  clientIp,
  resetClientIpConfig,
  trustProxySetting,
} from "../../artifacts/api-server/src/lib/client-ip.ts";
import { createRateLimiter } from "../../artifacts/api-server/src/lib/rate-limit.ts";
import { auditRowFor } from "../../artifacts/api-server/src/lib/audit.ts";
import {
  ORIGIN_PEER_GUARD_MODE_ENV,
  originPeerGuard,
} from "../../artifacts/api-server/src/middlewares/origin-peer-guard.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const requireFromApi = createRequire(path.join(root, "artifacts/api-server/package.json"));
const express = requireFromApi("express") as typeof import("express");

const REAL_CLIENT = "203.0.113.9";

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function useTrustedProxies(value: string | undefined): void {
  if (value === undefined) delete process.env.TRUST_PROXY_ADDRESSES;
  else process.env.TRUST_PROXY_ADDRESSES = value;
  resetClientIpConfig();
}

/** Simulates what the Cloudflare edge forwards: client-written XFF with the real IP appended. */
function viaTunnel(forgedXff: string): Record<string, string> {
  return {
    "x-forwarded-for": `${forgedXff}, ${REAL_CLIENT}`,
    "cf-connecting-ip": REAL_CLIENT,
  };
}

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  useTrustedProxies(undefined);
  delete process.env[ORIGIN_PEER_GUARD_MODE_ENV];
});

async function start(build: (app: import("express").Express) => void): Promise<string> {
  const app = express();
  app.set("trust proxy", trustProxySetting);
  build(app);
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function auditIpServer(): Promise<string> {
  return start((app) => {
    app.get("/audit-ip", (req, res) => {
      res.json({ audited: auditRowFor({ action: "view", req }).ipAddress, reqIp: req.ip });
    });
  });
}

test("resolver: trusted peer prefers CF-Connecting-IP, then the right-most untrusted XFF hop", () => {
  useTrustedProxies(undefined);
  const peer = { remoteAddress: "127.0.0.1" };
  assert.equal(clientIp({ headers: viaTunnel("6.6.6.6"), socket: peer }), REAL_CLIENT);
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": `6.6.6.6, ${REAL_CLIENT}` }, socket: peer }),
    REAL_CLIENT,
  );
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": `6.6.6.6, ${REAL_CLIENT}, 127.0.0.1` }, socket: peer }),
    REAL_CLIENT,
  );
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: "::ffff:127.0.0.1" } }), "127.0.0.1");
  assert.equal(clientIp({ headers: { "cf-connecting-ip": "not-an-ip" }, socket: peer }), "127.0.0.1");
});

test("resolver: an untrusted peer is recorded as itself and every forwarding header is ignored", () => {
  useTrustedProxies(undefined);
  const lanPeer = { remoteAddress: "192.168.50.23" };
  assert.equal(clientIp({ headers: viaTunnel("6.6.6.6"), socket: lanPeer }), "192.168.50.23");
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "1.1.1.1" }, socket: lanPeer }),
    "192.168.50.23",
  );
});

test("a forged X-Forwarded-For through the tunnel still records the real client IP in the audit row", async () => {
  useTrustedProxies(undefined);
  const base = await auditIpServer();

  for (const headers of [
    viaTunnel("6.6.6.6"),
    viaTunnel("10.0.0.1, 8.8.8.8"),
    { "x-forwarded-for": `6.6.6.6, ${REAL_CLIENT}` },
  ]) {
    const body = (await (await fetch(`${base}/audit-ip`, { headers })).json()) as Record<string, string>;
    assert.equal(body.audited, REAL_CLIENT);
    assert.equal(body.reqIp, REAL_CLIENT, "express req.ip agrees with the audit resolver");
  }
});

test("a direct LAN peer cannot write its own audit IP", async () => {
  useTrustedProxies("192.0.2.10");
  const base = await auditIpServer();
  const body = (await (await fetch(`${base}/audit-ip`, { headers: viaTunnel("6.6.6.6") })).json()) as Record<
    string,
    string
  >;
  assert.equal(body.audited, "127.0.0.1");
  assert.equal(body.reqIp, "127.0.0.1");
  useTrustedProxies(undefined);
});

async function limitedServer(): Promise<string> {
  const limiter = createRateLimiter({ windowMs: 60_000, limit: 2, message: { error: "limited" } });
  return start((app) => {
    app.post("/limited", limiter, (_req, res) => {
      res.json({ ok: true });
    });
  });
}

test("two different forged X-Forwarded-For headers through the tunnel share one rate-limit bucket", async () => {
  useTrustedProxies(undefined);
  const base = await limitedServer();
  const statuses: number[] = [];
  for (const forged of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
    statuses.push((await fetch(`${base}/limited`, { method: "POST", headers: viaTunnel(forged) })).status);
  }
  assert.deepEqual(statuses, [200, 200, 429]);
});

test("a direct LAN peer forging CF-Connecting-IP and X-Forwarded-For stays in its own bucket", async () => {
  useTrustedProxies("192.0.2.10");
  const base = await limitedServer();
  const statuses: number[] = [];
  for (const forged of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
    statuses.push(
      (
        await fetch(`${base}/limited`, {
          method: "POST",
          headers: { "x-forwarded-for": forged, "cf-connecting-ip": forged },
        })
      ).status,
    );
  }
  assert.deepEqual(statuses, [200, 200, 429]);
  useTrustedProxies(undefined);
});

async function guardedServer(): Promise<string> {
  return start((app) => {
    app.use(originPeerGuard);
    app.get("/ping", (_req, res) => {
      res.json({ ok: true });
    });
  });
}

test("origin peer guard: observe mode serves direct LAN peers; enforce mode rejects them", async () => {
  delete process.env[ORIGIN_PEER_GUARD_MODE_ENV];
  useTrustedProxies(undefined);
  const base = await guardedServer();
  assert.equal((await fetch(`${base}/ping`)).status, 200, "tunnel peer always served");

  useTrustedProxies("192.0.2.10");
  assert.equal((await fetch(`${base}/ping`)).status, 200, "observe is the default");

  process.env[ORIGIN_PEER_GUARD_MODE_ENV] = "enforce";
  const rejected = await fetch(`${base}/ping`, { headers: viaTunnel("6.6.6.6") });
  assert.equal(rejected.status, 403);
  assert.equal(((await rejected.json()) as { code?: string }).code, "DIRECT_ORIGIN_ACCESS");

  useTrustedProxies(undefined);
  assert.equal((await fetch(`${base}/ping`)).status, 200, "enforce still serves the tunnel peer");
  delete process.env[ORIGIN_PEER_GUARD_MODE_ENV];
});

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(abs, acc);
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) acc.push(abs);
  }
  return acc;
}

test("clientIp has exactly one implementation and every limiter uses the shared key generator", () => {
  const files = [
    ...sourceFiles(path.join(root, "artifacts/api-server/src")),
    ...sourceFiles(path.join(root, "lib/db/src")),
  ];
  const definitions = files.filter((file) => /export function clientIp\(/.test(fs.readFileSync(file, "utf8")));
  assert.deepEqual(
    definitions.map((file) => path.relative(root, file).split(path.sep).join("/")),
    ["artifacts/api-server/src/lib/client-ip.ts"],
  );

  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file).split(path.sep).join("/");
    assert.doesNotMatch(text, /x-forwarded-for"\][\s\S]{0,80}split\(","\)\[0\]/, `${rel} parses the left-most XFF entry`);
    assert.doesNotMatch(text, /\breq\.ip\b/, `${rel} reads req.ip instead of clientIp()`);
    if (rel !== "artifacts/api-server/src/lib/rate-limit.ts") {
      assert.doesNotMatch(text, /from "express-rate-limit"/, `${rel} builds a limiter without the shared key generator`);
    }
  }

  const app = read("artifacts/api-server/src/app.ts");
  assert.match(app, /app\.set\("trust proxy", trustProxySetting\)/);
  assert.doesNotMatch(app, /trust proxy", 1\)/);
  assert.match(app, /app\.use\(originPeerGuard\)/);
  assert.match(read("artifacts/api-server/src/lib/audit.ts"), /from "\.\/client-ip"/);
});

test("sessions record their origin at login and only fill it on refresh", () => {
  const repo = read("lib/db/src/repos/auth-sessions.ts");
  assert.match(repo, /COL_LENGTH\(N'dbo\.auth_sessions', N'ip_address'\)/);
  assert.match(repo, /ip_address, user_agent\)/);
  assert.match(repo, /ip_address = COALESCE\(ip_address, @ipAddress\)/);

  const issue = read("artifacts/api-server/src/lib/issue-auth-session.ts");
  assert.match(issue, /ipAddress: clientIp\(req\), userAgent: clientUserAgent\(req\)/);
  assert.match(read("artifacts/api-server/src/routes/auth.ts"), /origin: requestSessionOrigin\(req\)/);
  assert.match(read("artifacts/api-server/src/routes/portal.ts"), /origin: requestSessionOrigin\(req\)/);

  const migration = read("docs/migration/sql/030_auth_sessions_origin.sql");
  assert.match(migration, /IF COL_LENGTH\(N'dbo\.auth_sessions', N'ip_address'\) IS NULL/);
  assert.match(migration, /IF COL_LENGTH\(N'dbo\.auth_sessions', N'user_agent'\) IS NULL/);
  assert.match(migration, /USE \[ACE_ResultsPortal\]/);
  assert.doesNotMatch(migration, /LiveDB_ACE\]/);
});
