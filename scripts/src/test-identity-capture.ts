/**
 * Workstream 3: the photo taken when a patient opens a result is an accountability record.
 * No database is used: HTTP checks stop at authorisation, storage uses temp directories, and
 * the purge runs against injected repository functions.
 */
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const SECRET = "test-jwt-secret-identity-capture-0123456789abcdef";
process.env.JWT_SECRET = SECRET;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acerpts-capture-"));
process.env.RESULT_STORAGE_ROOT = path.join(tmp, "results");
process.env.IDENTITY_EVIDENCE_ROOT = path.join(tmp, "evidence");

const db = await import("@workspace/db");
db.resetResultStorageCache();
const auth = await import("../../artifacts/api-server/src/lib/auth.ts");
const grants = await import("../../artifacts/api-server/src/lib/result-grants.ts");
const capture = await import("../../artifacts/api-server/src/lib/identity-capture.ts");
const sealed = await import("../../artifacts/api-server/src/lib/sealed-bytes.ts");
const evidence = await import("../../artifacts/api-server/src/lib/sealed-evidence-store.ts");
const accessCodes = await import("../../artifacts/api-server/src/lib/result-access-code.ts");

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  grants.clearResultGrants();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fixture photo of the device holder")]);

function row(overrides: Partial<import("@workspace/db").IdentityCaptureRow>): import("@workspace/db").IdentityCaptureRow {
  return {
    id: 1,
    grantId: "GRANTGRANTGRANTGRANT01",
    patientId: 7,
    patientHisId: "HIS-7",
    resultId: 42,
    resultLabel: "Laboratory · cbc.pdf",
    sessionPublicId: null,
    status: "pending",
    declineReason: null,
    fileKey: null,
    sha256: null,
    sizeBytes: null,
    unlockIpAddress: "203.0.113.9",
    unlockUserAgent: "Mozilla/5.0",
    captureIpAddress: null,
    captureUserAgent: null,
    unlockedAt: new Date("2026-11-01T01:00:00Z"),
    resolvedAt: null,
    imagePurgedAt: null,
    location: null,
    ...overrides,
  };
}

// ------------------------------------------------------------ encryption at rest

test("the stored capture is unreadable without the key", () => {
  const stored = capture.identityCaptureStore.store(JPEG);
  assert.match(stored.fileKey, /^captures\/\d{4}\/\d{2}\/[0-9a-f]{32}\.sealed$/, "random name, original discarded");
  assert.equal(stored.sha256, createHash("sha256").update(JPEG).digest("hex"));

  const onDisk = fs.readFileSync(capture.identityCaptureStore.pathFor(stored.fileKey));
  assert.notDeepEqual(onDisk.subarray(0, 3), JPEG.subarray(0, 3), "no JPEG header on disk");
  assert.equal(onDisk.includes(Buffer.from("fixture photo")), false, "no plaintext on disk");

  assert.deepEqual(capture.identityCaptureStore.read(stored.fileKey), JPEG, "the right key opens it");
  assert.equal(sealed.openSealedBytes("identity-document", onDisk), null, "another purpose's key does not");
  assert.equal(sealed.openSealedBytes("result-access-code", onDisk), null);

  const wrongKey = createHash("sha256").update(`identity-capture:${"x".repeat(48)}`).digest();
  assert.throws(() => {
    const decipher = createDecipheriv("aes-256-gcm", wrongKey, onDisk.subarray(0, 12));
    decipher.setAuthTag(onDisk.subarray(12, 28));
    Buffer.concat([decipher.update(onDisk.subarray(28)), decipher.final()]);
  }, "a different JWT_SECRET cannot open it");

  capture.identityCaptureStore.remove(stored.fileKey);
  assert.equal(fs.existsSync(capture.identityCaptureStore.pathFor(stored.fileKey)), false);
});

test("the evidence root may not be, or sit inside, the medical-results root", () => {
  process.env.IDENTITY_EVIDENCE_ROOT = path.join(tmp, "results", "evidence");
  assert.throws(() => capture.identityCaptureStore.root(), evidence.EvidenceStoreUnavailableError);
  process.env.IDENTITY_EVIDENCE_ROOT = path.join(tmp, "evidence");
  assert.ok(capture.identityCaptureStore.root().endsWith("evidence"));
  assert.throws(() => capture.identityCaptureStore.pathFor("../../results/1/result.pdf"));
});

test("existing access-code envelopes still decrypt after moving to the shared AES-GCM helper", () => {
  const iv = randomBytes(12);
  const key = createHash("sha256").update(`result-access-code:${SECRET}`, "utf8").digest();
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update("ACE-LEGA-CY12", "utf8"), cipher.final()]);
  const legacyEnvelope = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  assert.equal(accessCodes.decryptAccessCode(legacyEnvelope), "ACE-LEGA-CY12");
  assert.equal(accessCodes.decryptAccessCode(accessCodes.encryptAccessCode("ACE-NEW0-CODE")), "ACE-NEW0-CODE");
});

// ------------------------------------------------------------ retention purge

test("retention purge removes only photos older than the window and keeps the record", async () => {
  const now = new Date("2026-11-11T00:00:00Z");
  const day = 24 * 60 * 60 * 1000;
  const oldPhoto = capture.identityCaptureStore.store(JPEG);
  const recentPhoto = capture.identityCaptureStore.store(JPEG);
  const rows = [
    row({ id: 1, status: "captured", fileKey: oldPhoto.fileKey, resolvedAt: new Date(now.getTime() - 100 * day) }),
    row({ id: 2, status: "captured", fileKey: recentPhoto.fileKey, resolvedAt: new Date(now.getTime() - 10 * day) }),
  ];
  const purgedIds: number[] = [];

  const purged = await capture.purgeExpiredIdentityCaptures({
    now,
    retentionDays: 90,
    listImagesCapturedBefore: async (before) =>
      rows.filter((r) => r.fileKey && r.resolvedAt! < before && !purgedIds.includes(r.id)),
    removeFile: capture.identityCaptureStore.remove,
    markImagePurged: async (id) => {
      purgedIds.push(id);
      const target = rows.find((r) => r.id === id)!;
      target.fileKey = null;
      target.imagePurgedAt = now;
    },
  });

  assert.equal(purged, 1);
  assert.deepEqual(purgedIds, [1]);
  assert.equal(fs.existsSync(capture.identityCaptureStore.pathFor(oldPhoto.fileKey)), false, "old photo deleted");
  assert.equal(fs.existsSync(capture.identityCaptureStore.pathFor(recentPhoto.fileKey)), true, "recent photo kept");
  assert.equal(capture.formatIdentityCaptureForReview(rows[0]!).status, "image_purged", "the record itself stays");
  assert.ok(rows[0]!.sha256 === null || typeof rows[0]!.sha256 === "string");
});

test("the retention window is bounded", () => {
  const key = capture.IDENTITY_CAPTURE_RETENTION_DAYS_ENV;
  const cases: Array<[string | undefined, number]> = [
    [undefined, 90],
    ["3", capture.RETENTION_DAYS_MIN],
    ["10000", capture.RETENTION_DAYS_MAX],
    ["not-a-number", 90],
    ["30", 30],
  ];
  for (const [value, expected] of cases) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    assert.equal(capture.identityCaptureRetentionDays(), expected, `retention for ${value}`);
  }
  delete process.env[key];
  const job = read("artifacts/api-server/src/lib/retention-purge.ts");
  assert.match(job, /identityCaptureRetentionDays\(\)/);
  assert.match(read("artifacts/api-server/src/index.ts"), /startRetentionPurgeJob\(\)/);
});

// ------------------------------------------------------------ declined never blocks viewing

test("a decline is shown as declined, a silent skip as missing — never guessed", () => {
  assert.equal(capture.formatIdentityCaptureForReview(row({ status: "declined", declineReason: "permission_denied" })).status, "declined");
  assert.equal(capture.formatIdentityCaptureForReview(row({ status: "declined", declineReason: "user_declined" })).declineReason, "user_declined");
  assert.equal(capture.formatIdentityCaptureForReview(row({ status: "pending" })).status, "missing");
  const captured = capture.formatIdentityCaptureForReview(row({ status: "captured", fileKey: "captures/2026/11/" + "a".repeat(32) + ".sealed" }));
  assert.equal(captured.status, "captured");
  assert.equal(captured.hasImage, true);

  const page = read("artifacts/ace-results-portal/src/pages/staff/identity-review.tsx");
  assert.match(page, /Declined —/);
  assert.match(page, /Missing — no photo and no decline recorded/);
});

test("a document opens only after a photo was captured for that unlock", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const download = portal.slice(
    portal.indexOf('router.get("/portal/results/:id/download"'),
    portal.indexOf('router.get("/portal/file/:token"'),
  );
  assert.match(download, /identityCapturesRepo\.findByGrantId\(access\.grant\.grantId\)/);
  assert.match(download, /if \(capture\?\.status !== "captured"\) \{\s*res\.status\(403\)\.json\(CAPTURE_REQUIRED\)/);

  const verify = portal.slice(portal.indexOf('router.post("/portal/verify"'), portal.indexOf('router.post("/portal/results/lock"'));
  assert.ok(
    verify.indexOf("identityCaptureReady()") < verify.indexOf("verifyResultAccessCode("),
    "no code is spent when a photo cannot be recorded",
  );
  assert.match(verify, /if \(!\(await requestIdentityCapture\([^)]*\)\)\) \{\s*consumeResultGrant\(grant\.grantId\);/);

  const dialog = read("artifacts/ace-results-portal/src/components/portal/identity-capture-dialog.tsx");
  assert.doesNotMatch(dialog, /Skip/, "there is no way past the photo step");
  const leave = dialog.slice(dialog.indexOf("function leaveWithoutPhoto"), dialog.indexOf("function handleOpenChange"));
  assert.match(leave, /declineIdentityCapture\(resultId, reason\)/, "leaving without a photo is still recorded, with the reason");
  assert.match(leave, /onDone\(false\)/);
  assert.match(dialog, /onDone\(true\)/);
  for (const page of ["results.tsx", "dashboard.tsx"]) {
    const source = read(`artifacts/ace-results-portal/src/pages/portal/${page}`);
    const done = source.slice(source.indexOf("function handleCaptureDone"));
    assert.match(done, /if \(captured\) \{\s*void open\w+\(target\);\s*return;\s*\}\s*closePortalResult\(target\.id\);/);
  }
});

test("the open document is view-only, watermarked, and closing it locks it again", () => {
  const viewer = read("artifacts/ace-results-portal/src/components/portal/result-preview.tsx");
  assert.doesNotMatch(viewer, /<iframe|<a\s|download=|target="_blank"/, "no browser PDF viewer, no Open, no Save");
  assert.match(viewer, /loadPdfjs\(\)/, "pages are drawn by the app, so Android shows them inline");
  assert.match(viewer, /drawWatermark\(context, canvas\.width, canvas\.height, watermark\)/, "watermark is in the pixels");
  assert.match(viewer, /`Ref \$\{viewer\.grantRef\}`/);
  assert.match(viewer, /print:hidden/);
  assert.match(viewer, /onContextMenu=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(viewer, /visibilitychange/, "hidden while the app is in the background");
  assert.match(viewer, /function close\(\) \{\s*closePortalResult\(viewer\.resultId\);/);
  assert.match(viewer, /addEventListener\("popstate", onBack\)/, "Back closes and locks too");
  assert.equal(capture.formatIdentityCaptureForReview(row({ grantId: "AbCdEfGh1234567890abcd" })).grantRef, "AbCdEfGh");
});

// ------------------------------------------------------------ HTTP authorisation (real app)

async function realApp(): Promise<string> {
  const { default: app } = await import("../../artifacts/api-server/src/app.ts");
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("the review screen is unreachable to a patient token", async () => {
  const base = await realApp();
  const portalToken = auth.signPortalToken({ patientId: 7, patientHisId: "HIS-7" });
  const headers = { Authorization: `Bearer ${portalToken}` };

  assert.equal((await fetch(`${base}/api/identity-captures?patientHisId=HIS-7`, { headers })).status, 401);
  assert.equal((await fetch(`${base}/api/identity-captures/1/image-url`, { headers })).status, 401);

  const { grant } = grants.issueResultGrant({ patientId: 7, resultId: 42, sessionPublicId: null });
  const patientFileToken = auth.signPortalDownloadToken(
    { resultId: 42, subjectId: 7, grantId: grant.grantId },
    grants.downloadExpiryForGrant(grant),
  );
  assert.equal((await fetch(`${base}/api/identity-evidence/${patientFileToken}`)).status, 401);
  assert.equal((await fetch(`${base}/api/identity-evidence/${portalToken}`)).status, 401);

  const app = read("artifacts/ace-results-portal/src/App.tsx");
  assert.match(app, /path="\/identity-review"[^\n]*roles=\{\["super_admin", "medical_records"\]\}/);
  const routes = read("artifacts/api-server/src/routes/identity-review.ts");
  const declared = [...routes.matchAll(/router\.(get|post)\(\s*"([^"]+)",\s*(\w+)/g)];
  for (const [, , route, firstHandler] of declared) {
    if (route === "/identity-evidence/:token") continue;
    assert.equal(firstHandler, "requireAuth", `${route} requires a staff token`);
  }
  assert.match(read("artifacts/api-server/src/lib/rbac.ts"), /role === "super_admin" \|\| role === "medical_records"/);
});

test("a capture can only be posted with a grant the caller holds for that result", async () => {
  const base = await realApp();
  const portalToken = auth.signPortalToken({ patientId: 7, patientHisId: "HIS-7" });
  const post = (resultId: number, grant?: string) =>
    fetch(`${base}/api/portal/results/${resultId}/identity-capture`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${portalToken}`,
        "Content-Type": "image/jpeg",
        ...(grant ? { "x-portal-result-unlock": grant } : {}),
      },
      body: JPEG,
    });

  const noGrant = await post(42);
  assert.equal(noGrant.status, 403);
  assert.equal(((await noGrant.json()) as { code: string }).code, "RESULTS_LOCKED");

  const otherPatient = grants.issueResultGrant({ patientId: 8, resultId: 42, sessionPublicId: null });
  assert.equal((await post(42, otherPatient.unlockToken)).status, 403);
  const otherResult = grants.issueResultGrant({ patientId: 7, resultId: 99, sessionPublicId: null });
  assert.equal((await post(42, otherResult.unlockToken)).status, 403);

  const decline = await fetch(`${base}/api/portal/results/42/identity-capture/decline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${portalToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "user_declined" }),
  });
  assert.equal(decline.status, 403);
});

// ------------------------------------------------------------ migration

test("migration 031 adds dedicated audit actions and the capture table idempotently", () => {
  const sql = read("docs/migration/sql/031_identity_captures.sql");
  assert.match(sql, /USE \[ACE_ResultsPortal\]/);
  assert.match(sql, /definition NOT LIKE N'%identity_capture_declined%'/);
  for (const action of [
    "login", "logout", "upload", "edit", "delete", "view", "download", "access_denied", "access_code_regen",
    "identity_capture", "identity_capture_declined",
  ]) {
    assert.match(sql, new RegExp(`N'${action}'`), `audit action ${action} kept or added`);
  }
  assert.match(sql, /IF OBJECT_ID\(N'dbo\.identity_captures', N'U'\) IS NULL/);
  assert.match(sql, /CONSTRAINT UQ_identity_captures_grant UNIQUE \(grant_id\)/, "one record per grant");
  assert.match(sql, /ON DELETE SET NULL/);
  assert.doesNotMatch(sql, /LiveDB_ACE\]/);
  assert.equal("identity_capture_declined".length <= 32, true, "fits audit_logs.action NVARCHAR(32)");
});
