/**
 * Workstream 4: government ID (front and back) at registration, reviewed by Medical Records,
 * images deleted after approval while the verdict survives.
 * No database: HTTP checks stop at authorisation, purges run against injected repositories.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { IdentityDocumentRow } from "@workspace/db";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

process.env.JWT_SECRET ||= "test-jwt-secret-identity-documents-0123456789ab";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acerpts-iddocs-"));
process.env.RESULT_STORAGE_ROOT = path.join(tmp, "results");
process.env.IDENTITY_DOCUMENT_ROOT = path.join(tmp, "id-documents");

const db = await import("@workspace/db");
db.resetResultStorageCache();
const auth = await import("../../artifacts/api-server/src/lib/auth.ts");
const docs = await import("../../artifacts/api-server/src/lib/identity-documents.ts");

const requireFromApi = createRequire(path.join(root, "artifacts/api-server/package.json"));
const express = requireFromApi("express") as typeof import("express");

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function listen(app: import("express").Express): Promise<string> {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("id card side")]);
const HOUR = 60 * 60 * 1000;

function doc(overrides: Partial<IdentityDocumentRow>): IdentityDocumentRow {
  return {
    id: 1,
    submissionId: "SUBMISSIONSUBMISSION01",
    patientHisId: "HIS-7",
    patientId: 7,
    side: "front",
    contentType: "image/jpeg",
    sha256: "a".repeat(64),
    sizeBytes: JPEG.length,
    fileKey: null,
    reviewStatus: "pending",
    reviewReason: null,
    reviewedById: null,
    reviewedByName: null,
    reviewedAt: null,
    submittedAt: new Date("2026-11-10T00:00:00Z"),
    submittedIpAddress: "203.0.113.9",
    submittedUserAgent: "Mozilla/5.0",
    imagesDeletedAt: null,
    ...overrides,
  };
}

// ------------------------------------------------------------ approved: images gone, verdict kept

test("an approved applicant's images are gone while the verdict survives", async () => {
  const now = new Date("2026-11-11T12:00:00Z");
  const approvedOld = docs.identityDocumentStore.store(JPEG);
  const approvedRecent = docs.identityDocumentStore.store(JPEG);
  const rejectedOld = docs.identityDocumentStore.store(JPEG);
  const abandoned = docs.identityDocumentStore.store(JPEG);
  const rows = [
    doc({ id: 1, reviewStatus: "approved", fileKey: approvedOld.fileKey, sha256: approvedOld.sha256, reviewedById: 3, reviewedByName: "mr.reyes", reviewedAt: new Date(now.getTime() - 25 * HOUR) }),
    doc({ id: 2, reviewStatus: "approved", fileKey: approvedRecent.fileKey, reviewedByName: "mr.reyes", reviewedAt: new Date(now.getTime() - 1 * HOUR) }),
    doc({ id: 3, reviewStatus: "rejected", fileKey: rejectedOld.fileKey, reviewReason: "Blurred", reviewedByName: "mr.reyes", reviewedAt: new Date(now.getTime() - 8 * 24 * HOUR) }),
    doc({ id: 4, reviewStatus: "pending", fileKey: abandoned.fileKey, submittedAt: new Date(now.getTime() - 25 * HOUR) }),
  ];
  const registered = new Set<number>();
  let window: { approvedBefore: Date; rejectedBefore: Date; abandonedBefore: Date } | null = null;

  const deleted = await docs.purgeIdentityDocumentImages({
    now,
    approvedRetentionHours: 24,
    rejectedRetentionDays: 7,
    listImagesDue: async (w) => {
      window = w;
      return rows.filter(
        (r) =>
          r.fileKey &&
          ((r.reviewStatus === "approved" && r.reviewedAt! < w.approvedBefore) ||
            (r.reviewStatus === "rejected" && r.reviewedAt! < w.rejectedBefore) ||
            (r.reviewStatus === "pending" && !registered.has(r.id) && r.submittedAt < w.abandonedBefore)),
      );
    },
    removeFile: docs.identityDocumentStore.remove,
    markImageDeleted: async (id) => {
      const r = rows.find((row) => row.id === id)!;
      r.fileKey = null;
      r.imagesDeletedAt = now;
      if (r.reviewStatus === "pending") r.reviewStatus = "expired";
    },
  });

  assert.equal(deleted, 3);
  assert.deepEqual(window!.approvedBefore, new Date(now.getTime() - 24 * HOUR));
  assert.deepEqual(window!.rejectedBefore, new Date(now.getTime() - 7 * 24 * HOUR));
  assert.deepEqual(window!.abandonedBefore, new Date(now.getTime() - docs.ABANDONED_SUBMISSION_HOURS * HOUR));

  const exists = (key: string) => fs.existsSync(docs.identityDocumentStore.pathFor(key));
  assert.equal(exists(approvedOld.fileKey), false, "approved image deleted after the grace period");
  assert.equal(exists(approvedRecent.fileKey), true, "still inside the grace period");
  assert.equal(exists(rejectedOld.fileKey), false);
  assert.equal(exists(abandoned.fileKey), false);

  const verdict = rows[0]!;
  assert.equal(verdict.reviewStatus, "approved", "verdict survives");
  assert.equal(verdict.sha256, approvedOld.sha256, "hash survives");
  assert.equal(verdict.reviewedByName, "mr.reyes", "reviewer survives");
  assert.ok(verdict.reviewedAt && verdict.imagesDeletedAt, "times survive");
  assert.equal(rows[3]!.reviewStatus, "expired");

  const repo = read("lib/db/src/repos/identity-documents.ts");
  const markDeleted = repo.slice(repo.indexOf("export async function markImageDeleted"));
  assert.match(markDeleted, /SET file_key = NULL, images_deleted_at = SYSDATETIMEOFFSET\(\)/);
  assert.doesNotMatch(markDeleted, /sha256\s*=|reviewed_by|review_reason\s*=/, "deletion never touches the verdict");
});

test("the approval grace period is a short, bounded config key", () => {
  const key = docs.IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS_ENV;
  const cases: Array<[string | undefined, number]> = [
    [undefined, 24],
    ["0", 0],
    ["6", 6],
    ["9999", docs.APPROVED_RETENTION_HOURS_MAX],
    ["-1", 24],
  ];
  for (const [value, expected] of cases) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    assert.equal(docs.approvedRetentionHours(), expected, `grace for ${value}`);
  }
  delete process.env[key];
  assert.equal(docs.rejectedRetentionDays(), 7);
  assert.match(read("artifacts/api-server/src/lib/retention-purge.ts"), /purgeIdentityDocumentImages\(/);
});

// ------------------------------------------------------------ rejected cannot complete registration

test("a rejected applicant cannot complete registration or sign in", () => {
  const front = doc({ side: "front" });
  const back = doc({ id: 2, side: "back" });
  assert.equal(docs.completePendingSubmission([front, back]), front.submissionId);
  assert.equal(docs.completePendingSubmission([front]), null, "both sides are required");
  assert.equal(docs.completePendingSubmission([]), null);
  const rejected = [doc({ reviewStatus: "rejected", reviewReason: "Name does not match" }), doc({ id: 2, side: "back", reviewStatus: "rejected", reviewReason: "Name does not match" })];
  assert.equal(docs.completePendingSubmission(rejected), null, "a rejected submission never creates an account");

  const rejectedGate = docs.identityLoginDecision(rejected);
  assert.equal(rejectedGate.allowed, false);
  assert.equal(rejectedGate.allowed === false && rejectedGate.code, "IDENTITY_REVIEW_REJECTED");
  assert.match(rejectedGate.allowed === false ? rejectedGate.error : "", /Name does not match/);
  assert.equal(docs.identityLoginDecision([front, back]).allowed, false, "pending cannot sign in either");
  assert.equal(docs.identityLoginDecision([doc({ reviewStatus: "approved" })]).allowed, true);
  assert.equal(docs.identityLoginDecision([]).allowed, true, "accounts made before this control are unaffected");

  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const register = portal.slice(portal.indexOf('router.post("/portal/register"'), portal.indexOf('router.post("/portal/recover/request"'));
  assert.ok(
    register.indexOf("completePendingSubmission(") < register.indexOf("registerPortalAccount(parsed)"),
    "the ID check runs before any account is created",
  );
  assert.match(register, /IDENTITY_DOCUMENTS_REQUIRED/);
  assert.match(register, /res\.status\(503\)\.json\(IDENTITY_DOCUMENTS_UNAVAILABLE\)/, "fails closed without migration 032");

  const login = portal.slice(portal.indexOf('router.post("/portal/login"'), portal.indexOf('router.post("/portal/change-password"'));
  assert.ok(login.indexOf("comparePassword(") < login.indexOf("identityLoginDecision("), "gate only after the password matched");
  assert.ok(login.indexOf("identityLoginDecision(") < login.indexOf("issueAuthSession("), "no session before the gate");
});

// ------------------------------------------------------------ separate upload parser

test("ID uploads use their own parser: images only, small cap, memory only", async () => {
  const app = express();
  app.post("/id", docs.identityDocumentUpload(), (req, res) => {
    const files = req.files as Record<string, Array<{ buffer: Buffer; mimetype: string }>>;
    res.json({ front: files.front?.[0]?.buffer.length, back: files.back?.[0]?.buffer.length });
  });
  app.use((err: unknown, _req: unknown, res: import("express").Response, _next: unknown) => {
    res.status(400).json({ error: String((err as { code?: string }).code ?? err) });
  });
  const base = await listen(app);
  const form = (parts: Array<[string, Buffer, string, string]>) => {
    const body = new FormData();
    for (const [field, bytes, type, name] of parts) body.append(field, new Blob([bytes], { type }), name);
    return body;
  };

  const ok = await fetch(`${base}/id`, {
    method: "POST",
    body: form([["front", JPEG, "image/jpeg", "front.jpg"], ["back", JPEG, "image/jpeg", "back.jpg"]]),
  });
  const okBody = await ok.text();
  assert.equal(ok.status, 200, okBody);
  assert.deepEqual(JSON.parse(okBody), { front: JPEG.length, back: JPEG.length });

  const pdf = await fetch(`${base}/id`, { method: "POST", body: form([["front", Buffer.from("%PDF-1.4"), "application/pdf", "id.pdf"]]) });
  assert.equal(pdf.status, 400, "PDF is allowed for results, never for IDs");

  process.env[docs.IDENTITY_DOCUMENT_MAX_BYTES_ENV] = "1024";
  const capped = express();
  capped.post("/id", docs.identityDocumentUpload(), (_req, res) => res.json({ ok: true }));
  capped.use((err: unknown, _req: unknown, res: import("express").Response, _next: unknown) => {
    res.status(400).json({ error: (err as { code?: string }).code });
  });
  const cappedBase = await listen(capped);
  const big = await fetch(`${cappedBase}/id`, {
    method: "POST",
    body: form([["front", Buffer.concat([JPEG, Buffer.alloc(2048)]), "image/jpeg", "front.jpg"]]),
  });
  assert.equal(((await big.json()) as { error: string }).error, "LIMIT_FILE_SIZE");
  delete process.env[docs.IDENTITY_DOCUMENT_MAX_BYTES_ENV];

  const lib = read("artifacts/api-server/src/lib/identity-documents.ts");
  assert.match(lib, /storage: multer\.memoryStorage\(\)/);
  assert.equal(docs.identityDocumentMaxBytes() <= 5 * 1024 * 1024, true);
  const resultsUpload = read("artifacts/api-server/src/lib/storage.ts");
  assert.match(resultsUpload, /limits: \{ fileSize: getMaxFileBytes\(\) \}/, "results upload limits untouched");
  assert.ok(docs.identityDocumentStore.root().endsWith("id-documents"));
});

// ------------------------------------------------------------ no patient path to any ID image

test("no path lets a patient fetch an ID image, theirs or anyone else's", async () => {
  const { default: app } = await import("../../artifacts/api-server/src/app.ts");
  const base = await listen(app);
  const portalToken = auth.signPortalToken({ patientId: 7, patientHisId: "HIS-7" });
  const registrationToken = auth.signRegistrationToken({ patientHisId: "HIS-8" });
  const asPatient = { Authorization: `Bearer ${portalToken}` };

  assert.equal((await fetch(`${base}/api/identity-documents`, { headers: asPatient })).status, 401);
  assert.equal((await fetch(`${base}/api/identity-documents/1/image-url`, { headers: asPatient })).status, 401);
  assert.equal(
    (await fetch(`${base}/api/identity-documents/submissions/SUBMISSIONSUBMISSION01/review`, {
      method: "POST",
      headers: { ...asPatient, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    })).status,
    401,
  );
  for (const token of [portalToken, registrationToken]) {
    assert.equal((await fetch(`${base}/api/identity-evidence/${token}`)).status, 401);
  }

  const upload = await fetch(`${base}/api/portal/registration/identity-documents`, { method: "POST" });
  assert.equal(upload.status, 401, "upload needs a registration token");
  const forged = await fetch(`${base}/api/portal/registration/identity-documents`, {
    method: "POST",
    headers: { "X-Registration-Token": portalToken },
  });
  assert.equal(forged.status, 401, "a portal session token is not a registration token");

  const portal = read("artifacts/api-server/src/routes/portal.ts");
  assert.doesNotMatch(portal, /identityDocumentStore\.read\(/, "no patient route reads an ID image");
  assert.doesNotMatch(portal, /signEvidenceViewToken/, "no patient route mints an image URL");
  const review = read("artifacts/api-server/src/routes/identity-review.ts");
  for (const route of ["/identity-documents", "/identity-documents/:id/image-url", "/identity-documents/submissions/:submissionId/review"]) {
    const start = review.indexOf(`"${route}"`);
    const slice = review.slice(start, start + 400);
    assert.match(slice, /requireAuth/, `${route} requires staff auth`);
    assert.match(slice, /allowReviewer\(/, `${route} is reviewer-only`);
  }
});

test("the review queue is audited", () => {
  const review = read("artifacts/api-server/src/routes/identity-review.ts");
  const queue = review.slice(review.indexOf('"/identity-documents"'), review.indexOf('"/identity-documents/:id/image-url"'));
  assert.match(queue, /logAudit\(\{[\s\S]*operation: "identity_document_queue"/);
  const image = review.slice(review.indexOf('"/identity-documents/:id/image-url"'), review.indexOf('"/identity-documents/submissions/'));
  assert.match(image, /operation: "identity_document_image_view"/);
  const decide = review.slice(review.indexOf('"/identity-documents/submissions/'));
  assert.match(decide, /action: "identity_document_review"/);
  assert.match(decide, /reviewerName: req\.user!\.username/);
  assert.match(decide, /decision === "rejected" && reason\.length < 3/, "a rejection needs a reason");
});

test("submissions are grouped front first for the reviewer", () => {
  const grouped = docs.groupSubmissions([doc({ id: 2, side: "back" }), doc({ id: 1, side: "front" })]);
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0]!.sides.map((s) => s.side), ["front", "back"]);
});

test("the ID scanner keeps exactly the card-shaped frame, for portrait and landscape cameras", async () => {
  const frameMath = await import("../../artifacts/ace-results-portal/src/lib/id-card-frame.ts");
  const views = [
    { width: 390, height: 700 },
    { width: 1280, height: 720 },
  ];
  const videos = [
    { width: 1080, height: 1920 },
    { width: 1920, height: 1080 },
  ];
  for (const view of views) {
    const frame = frameMath.idCardFrame(view);
    assert.ok(Math.abs(frame.width / frame.height - frameMath.ID_CARD_RATIO) < 1e-9, "frame is ID-1 shaped");
    assert.ok(frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= view.width && frame.y + frame.height <= view.height);
    for (const video of videos) {
      const crop = frameMath.frameToVideoRect(frame, view, video);
      assert.ok(Math.abs(crop.width / crop.height - frameMath.ID_CARD_RATIO) < 1e-9, "crop keeps the card shape");
      assert.ok(crop.x >= 0 && crop.y >= 0, `crop starts inside the ${video.width}x${video.height} video`);
      assert.ok(crop.x + crop.width <= video.width + 1e-6 && crop.y + crop.height <= video.height + 1e-6, "crop ends inside the video");
    }
  }
  // A centred frame on a same-shaped, same-size view maps to the same pixels.
  const same = frameMath.frameToVideoRect({ x: 10, y: 20, width: 100, height: 50 }, { width: 200, height: 100 }, { width: 200, height: 100 });
  assert.deepEqual(same, { x: 10, y: 20, width: 100, height: 50 });

  const scanner = read("artifacts/ace-results-portal/src/components/portal/id-card-scanner.tsx");
  assert.match(scanner, /drawImage\(video, source\.x, source\.y, source\.width, source\.height/, "only the framed region is kept");
  assert.match(scanner, /facingMode: \{ ideal: "environment" \}/);
  assert.match(scanner, /createPortal\(/);
  const step = read("artifacts/ace-results-portal/src/components/portal/id-document-step.tsx");
  assert.match(step, /<IdCardScanner/);
  assert.doesNotMatch(step, /capture="environment"/, "the upload button opens the file picker or gallery");
  const register = read("artifacts/ace-results-portal/src/pages/register.tsx");
  assert.match(register, /onInteractOutside=\{\(event\) => \{\s*if \(isInsideIdScanner\(event\.target\)\) event\.preventDefault\(\);/);
});

test("activating an existing hospital record writes the new email inside its own transaction", () => {
  const activation = read("artifacts/api-server/src/lib/portal-activation.ts");
  const tx = activation.slice(activation.indexOf("withTransaction(async (tx) =>"), activation.indexOf('"portal_account_activated"'));
  assert.doesNotMatch(tx, /patientsRepo\.updatePatient\(/, "a second connection would wait on this transaction's row lock");
  assert.match(tx, /updatePortalUserId\(\s*current\.id,\s*portalUser\.id,\s*tx,\s*emailChanged \? \{ email: normalizedEmail \} : undefined,?\s*\)/);
  for (const call of tx.matchAll(/(?:patientsRepo|usersRepo)\.\w+\(([^)]*)\)/g)) {
    assert.match(call[0], /\btx\b/, `${call[0]} runs inside the transaction`);
  }
});

test("calendar month and year pickers use the app dropdown, not a native select", () => {
  const calendar = read("artifacts/ace-results-portal/src/components/ui/calendar.tsx");
  assert.match(calendar, /Dropdown: CalendarDropdown/);
  assert.match(calendar, /<OptionSelect/);
  assert.doesNotMatch(calendar, /<select/);
});

test("migration 032 creates the document table and keeps every audit action", () => {
  const sql = read("docs/migration/sql/032_patient_identity_documents.sql");
  assert.match(sql, /USE \[ACE_ResultsPortal\]/);
  assert.match(sql, /definition NOT LIKE N'%identity_document_review%'/);
  for (const action of [
    "login", "logout", "upload", "edit", "delete", "view", "download", "access_denied", "access_code_regen",
    "identity_capture", "identity_capture_declined", "identity_document_upload", "identity_document_review",
  ]) {
    assert.match(sql, new RegExp(`N'${action}'`));
  }
  assert.match(sql, /IF OBJECT_ID\(N'dbo\.patient_identity_documents', N'U'\) IS NULL/);
  assert.match(sql, /UNIQUE \(submission_id, side\)/);
  assert.match(sql, /review_status <> 'rejected' OR LEN\(review_reason\) >= 3/);
  assert.doesNotMatch(sql, /REFERENCES dbo\.users/, "no second cascade path from users");
  assert.doesNotMatch(sql, /LiveDB_ACE\]/);
});
