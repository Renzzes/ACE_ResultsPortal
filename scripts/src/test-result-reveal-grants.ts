/**
 * Workstream 2: the access code is spent once on POST /portal/verify; every document read is
 * authorised by a short-lived, result-bound grant that the server can refuse.
 *
 * Part A drives the real Express app: the grant check runs before any database lookup, so a
 * request carrying only X-Portal-Access-Code is refused without a database.
 *
 * Part B is the end-to-end flow at the grant layer: the real portal client store and
 * customFetch talk over HTTP to handlers built from the same functions routes/portal.ts uses
 * (verifyResultAccessCode, issueResultGrant, authorizePortalResultGrant,
 * signPortalDownloadToken, authorizePortalFileToken). Patient/result rows are fixtures because
 * no test here may touch ACE_ResultsPortal. Part C pins the route wiring to those functions.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

process.env.JWT_SECRET ||= "test-jwt-secret-result-reveal-grants-0123456789";
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "acerpts-grants-"));
process.env.RESULT_STORAGE_ROOT = storageRoot;

const auth = await import("../../artifacts/api-server/src/lib/auth.ts");
const grants = await import("../../artifacts/api-server/src/lib/result-grants.ts");
const access = await import("../../artifacts/api-server/src/lib/portal-result-access.ts");
const codes = await import("../../artifacts/api-server/src/lib/result-access-code.ts");
const client = await import("../../artifacts/ace-results-portal/src/lib/portal-results-access.ts");
// Same module instance the portal client resolves through its @workspace/api-client-react link.
const apiClient = await import("../../lib/api-client-react/src/index.ts");

const requireFromApi = createRequire(path.join(root, "artifacts/api-server/package.json"));
const express = requireFromApi("express") as typeof import("express");

const servers: Server[] = [];
const realFetch = globalThis.fetch;
let fixtureBase = "";

after(() => {
  client.clearPortalResultGrants();
  grants.setResultGrantClock(null);
  grants.clearResultGrants();
  globalThis.fetch = realFetch;
  for (const server of servers) server.close();
  fs.rmSync(storageRoot, { recursive: true, force: true });
});

async function listen(app: import("express").Express): Promise<string> {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// ---------------------------------------------------------------- Part A: the real app

test("A1. the real download route refuses a request carrying only x-portal-access-code", async () => {
  const { default: app } = await import("../../artifacts/api-server/src/app.ts");
  const base = await listen(app);
  const portalToken = auth.signPortalToken({ patientId: 7, patientHisId: "HIS-7" });

  const codeOnly = await realFetch(`${base}/api/portal/results/42/download`, {
    headers: { Authorization: `Bearer ${portalToken}`, "x-portal-access-code": "ACE-ABCD-EFGH" },
  });
  assert.equal(codeOnly.status, 403);
  assert.equal(((await codeOnly.json()) as { code: string }).code, "RESULTS_LOCKED");

  const forged = await realFetch(`${base}/api/portal/results/42/download`, {
    headers: { Authorization: `Bearer ${portalToken}`, "x-portal-result-unlock": "not-a-grant" },
  });
  assert.equal(forged.status, 403);
  assert.equal(((await forged.json()) as { code: string }).code, "UNLOCK_EXPIRED");
});

test("A2. the real file route refuses a bearer URL whose grant has ended", async () => {
  const { default: app } = await import("../../artifacts/api-server/src/app.ts");
  const base = await listen(app);
  const { grant } = grants.issueResultGrant({ patientId: 7, resultId: 42, sessionPublicId: null });
  const fileToken = auth.signPortalDownloadToken(
    { resultId: 42, subjectId: 7, grantId: grant.grantId },
    grants.downloadExpiryForGrant(grant),
  );
  grants.revokeResultGrantsForPatient(7);

  const res = await realFetch(`${base}/api/portal/file/${fileToken}`);
  assert.equal(res.status, 401);
  assert.equal(((await res.json()) as { code: string }).code, "DOWNLOAD_TOKEN_INVALID");
});

// ---------------------------------------------------------------- Part B: end to end

const PATIENT_ID = 7;
const RESULT_ID = 42;
const SESSION_ID = "SESSIONSESSIONSESSION1";
const ACCESS_CODE = "ACE-REAL-CODE";
const FILE_BYTES = Buffer.from("%PDF-1.4 fixture document");
const seenDocumentHeaders: Array<Record<string, string | string[] | undefined>> = [];
let lockCalls = 0;

before(async () => {
  const accessCodeHash = await auth.hashAccessCode(ACCESS_CODE);
  const app = express();
  app.use(express.json());
  const portalUser = { patientId: PATIENT_ID, sessionPublicId: SESSION_ID };

  app.post("/api/portal/verify", async (req, res) => {
    const ok = await codes.verifyResultAccessCode({ accessCodeHash }, String(req.body?.accessCode ?? ""));
    if (!ok || Number(req.body?.resultId) !== RESULT_ID) {
      res.status(401).json({ error: access.RESULTS_ACCESS_INVALID_ERROR });
      return;
    }
    const { grant, unlockToken } = grants.issueResultGrant({ ...portalUser, resultId: RESULT_ID });
    res.json({ unlocked: true, resultId: RESULT_ID, unlockToken, expiresAt: new Date(grant.expiresAt).toISOString() });
  });

  app.get("/api/portal/results/:id/download", (req, res) => {
    seenDocumentHeaders.push({ ...req.headers });
    const check = access.authorizePortalResultGrant(req, Number(req.params.id), portalUser);
    if (!check.ok) {
      res.status(403).json({ error: check.error, code: check.code });
      return;
    }
    const expiresAt = grants.downloadExpiryForGrant(check.grant);
    const token = auth.signPortalDownloadToken(
      { resultId: RESULT_ID, subjectId: PATIENT_ID, grantId: check.grant.grantId },
      expiresAt,
    );
    res.json({ url: `/api/portal/file/${token}`, expiresAt: expiresAt.toISOString() });
  });

  app.get("/api/portal/file/:token", (req, res) => {
    const authorized = access.authorizePortalFileToken(req.params.token);
    if (!authorized) {
      res.status(401).json({ error: access.DOWNLOAD_TOKEN_INVALID_ERROR, code: "DOWNLOAD_TOKEN_INVALID" });
      return;
    }
    grants.consumeResultGrant(authorized.grant.grantId);
    res.type("application/pdf").send(FILE_BYTES);
  });

  app.post("/api/portal/results/lock", (_req, res) => {
    lockCalls += 1;
    res.json({ locked: true, revoked: grants.revokeResultGrantsForSession(SESSION_ID) });
  });

  fixtureBase = await listen(app);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    realFetch(typeof input === "string" && input.startsWith("/") ? `${fixtureBase}${input}` : input, init)) as typeof fetch;
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (key: string) => (key === "ace_portal_token" ? "portal-session-token" : null),
  };
  apiClient.setPortalResultGrantGetter((url) => client.getPortalResultGrantForRequest(url));
});

async function readDocument(): Promise<Buffer> {
  const { url } = await apiClient.getPortalResultDownloadUrl(RESULT_ID);
  const res = await fetch(url);
  assert.equal(res.status, 200);
  return Buffer.from(await res.arrayBuffer());
}

async function expectRefused(code: string): Promise<void> {
  await assert.rejects(apiClient.getPortalResultDownloadUrl(RESULT_ID), (err: unknown) => {
    assert.ok(err instanceof apiClient.ApiError);
    assert.equal(err.status, 403);
    assert.equal((err.data as { code: string }).code, code);
    // Re-prompt: the page drops the grant and shows the code prompt with a reason.
    assert.equal(client.relockIfGrantRefused(err, RESULT_ID), true);
    return true;
  });
  assert.equal(client.hasPortalResultGrant(RESULT_ID), false);
  assert.match(
    client.portalResultLockNotice(client.takePortalResultLockReason(RESULT_ID)) ?? "",
    /Enter the access code again/,
  );
}

test("B1. unlock → read once → re-prompt → read; grant expiry also re-prompts", async () => {
  let now = Date.now();
  grants.setResultGrantClock(() => now);

  // Unlock: the code is spent on /portal/verify and only the grant is kept.
  assert.equal((await client.unlockPortalResult(RESULT_ID, ACCESS_CODE)).ok, true);
  const held = client.heldPortalResultGrant(RESULT_ID);
  assert.ok(held);
  assert.ok(!held.token.includes(ACCESS_CODE));
  assert.ok(held.expiresAt - Date.now() <= auth.PORTAL_RESULT_UNLOCK_TTL_MS);

  // Read once. Serving the bytes ends the grant: a second view needs a new unlock.
  assert.deepEqual(await readDocument(), FILE_BYTES);
  await expectRefused("UNLOCK_EXPIRED");

  // The patient types the code again; a URL is minted, then the 15 minutes pass on the server.
  assert.equal((await client.unlockPortalResult(RESULT_ID, ACCESS_CODE)).ok, true);
  const { url: earlierFileUrl } = await apiClient.getPortalResultDownloadUrl(RESULT_ID);
  now += auth.PORTAL_RESULT_UNLOCK_TTL_MS + 1000;
  await expectRefused("UNLOCK_EXPIRED");
  assert.equal((await fetch(earlierFileUrl)).status, 401, "a bearer URL never outlives its grant");

  // And again: reading works.
  assert.equal((await client.unlockPortalResult(RESULT_ID, ACCESS_CODE)).ok, true);
  assert.deepEqual(await readDocument(), FILE_BYTES);

  for (const headers of seenDocumentHeaders) {
    assert.equal(headers["x-portal-access-code"], undefined, "the access code is never sent to a document route");
  }
  grants.setResultGrantClock(null);
});

test("B2. a wrong code holds nothing and the client keeps no code after a successful unlock", async () => {
  client.clearPortalResultGrants();
  assert.equal((await client.unlockPortalResult(RESULT_ID, "ACE-WRONG-CODE")).ok, false);
  assert.equal(client.hasPortalResultGrant(RESULT_ID), false);

  assert.equal((await client.unlockPortalResult(RESULT_ID, ACCESS_CODE)).ok, true);
  assert.deepEqual(
    Object.keys(client).filter((name) => /^(get|set|clear)\w*AccessCode/.test(name)),
    [],
    "no getter or setter for a stored access code exists",
  );

  const source = read("artifacts/ace-results-portal/src/lib/portal-results-access.ts");
  assert.doesNotMatch(source, /Map<number, string>/, "no per-result string store that could hold a code");
  assert.doesNotMatch(source, /x-portal-access-code/i);
  assert.match(source, /holdPortalResultGrant\(resultId, data\.unlockToken, data\.expiresAt\)/);

  const dialog = read("artifacts/ace-results-portal/src/components/portal/results-unlock-dialog.tsx");
  assert.match(dialog, /if \(!open\) \{\s*setAccessCode\(""\)/, "the typed code is cleared when the prompt closes");
});

test("B3. idle re-lock drops every grant on the client and asks the server to revoke them", async () => {
  client.clearPortalResultGrants();
  assert.equal((await client.unlockPortalResult(RESULT_ID, ACCESS_CODE)).ok, true);
  const started = Date.now();
  client.notePortalActivity(started);

  assert.equal(client.checkPortalResultIdle(started + client.PORTAL_RESULT_IDLE_LOCK_MS - 1000), false);
  assert.equal(client.hasPortalResultGrant(RESULT_ID), true);

  const lockCallsBefore = lockCalls;
  assert.equal(client.checkPortalResultIdle(started + client.PORTAL_RESULT_IDLE_LOCK_MS), true);
  assert.equal(client.hasPortalResultGrant(RESULT_ID), false);
  assert.equal(client.takePortalResultLockReason(RESULT_ID), "idle");
  for (let i = 0; i < 50 && lockCalls === lockCallsBefore; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(lockCalls, lockCallsBefore + 1);
});

test("B4. a service restart or sign-out refuses grants and bearer URLs minted before it", () => {
  const { grant, unlockToken } = grants.issueResultGrant({ patientId: 3, resultId: 9, sessionPublicId: SESSION_ID });
  const fileToken = auth.signPortalDownloadToken(
    { resultId: 9, subjectId: 3, grantId: grant.grantId },
    grants.downloadExpiryForGrant(grant),
  );
  const req = { headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: unlockToken } };
  const user = { patientId: 3, sessionPublicId: SESSION_ID };
  assert.equal(access.authorizePortalResultGrant(req, 9, user).ok, true);
  assert.ok(access.authorizePortalFileToken(fileToken));

  grants.clearResultGrants();
  assert.deepEqual(access.authorizePortalResultGrant(req, 9, user), {
    ok: false,
    code: "UNLOCK_EXPIRED",
    error: access.UNLOCK_EXPIRED_ERROR,
  });
  assert.equal(access.authorizePortalFileToken(fileToken), null);

  const again = grants.issueResultGrant({ patientId: 3, resultId: 9, sessionPublicId: SESSION_ID });
  assert.equal(grants.revokeResultGrantsForSession(SESSION_ID), 1);
  assert.equal(
    access.authorizePortalResultGrant({ headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: again.unlockToken } }, 9, user).ok,
    false,
  );
});

test("B5. a download URL never outlives the grant it came from", () => {
  let now = Date.now();
  grants.setResultGrantClock(() => now);
  const { grant } = grants.issueResultGrant({ patientId: 4, resultId: 8, sessionPublicId: null });
  assert.equal(grants.downloadExpiryForGrant(grant).getTime(), now + auth.DOWNLOAD_TOKEN_TTL_MS);
  now = grant.expiresAt - 60_000;
  assert.equal(grants.downloadExpiryForGrant(grant).getTime(), grant.expiresAt);
  grants.setResultGrantClock(null);
});

// ---------------------------------------------------------------- Part C: route wiring

test("C. routes/portal.ts uses exactly these functions, and the code is compared only on verify", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const download = portal.slice(
    portal.indexOf('router.get("/portal/results/:id/download"'),
    portal.indexOf('router.get("/portal/file/:token"'),
  );
  assert.ok(
    download.indexOf("authorizePortalResultGrant(") < download.indexOf("patientsRepo.findPatientById("),
    "the grant is checked before any database lookup",
  );
  assert.match(download, /downloadExpiryForGrant\(access\.grant\)/);
  assert.match(download, /signPortalDownloadToken\(/);

  assert.ok(
    download.indexOf("identityCapturesRepo.findByGrantId(") < download.indexOf("patientsRepo.findPatientById("),
    "no document without the security photo for this unlock",
  );
  assert.match(download, /capture\?\.status !== "captured"/);

  const fileStart = portal.indexOf('router.get("/portal/file/:token"');
  const file = portal.slice(fileStart, portal.indexOf('router.post("/portal/change-password"', fileStart));
  assert.match(file, /authorizePortalFileToken\(token\)/);
  assert.ok(file.indexOf("consumeResultGrant(") < file.indexOf("createReadStream("), "one unlock, one view");
  assert.doesNotMatch(file, /filename=/, "no file name offered to save under");

  const logout = portal.slice(portal.indexOf('router.post("/portal/logout"'));
  assert.match(logout, /revokeResultGrantsForSession\(sid\)/);
  assert.match(read("artifacts/api-server/src/routes/auth.ts"), /revokeResultGrantsForSession\(publicId\)/);

  const serverSources = ["routes/portal.ts", "lib/portal-result-access.ts", "lib/result-grants.ts"].map((rel) =>
    read(`artifacts/api-server/src/${rel}`),
  );
  for (const source of serverSources) assert.doesNotMatch(source, /x-portal-access-code/i);
  assert.equal(portal.match(/verifyResultAccessCode\(/g)?.length, 1, "bcrypt comparison only on POST /portal/verify");
});
