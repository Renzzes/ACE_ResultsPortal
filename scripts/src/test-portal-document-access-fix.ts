/**
 * Issue D: unlock → download authorization + distinct failure codes.
 * Isolated unit / contract tests — no live DB, mail, or patient documents.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  process.env.JWT_SECRET = "test-jwt-secret-portal-document-access-fix-32ch";
}

test("1. verify issues a registered unlock grant after valid code (source contract)", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const verifyStart = portal.indexOf('router.post("/portal/verify"');
  const verifyEnd = portal.indexOf('router.post("/portal/results/unlock"');
  const verify = portal.slice(verifyStart, verifyEnd);
  assert.match(verify, /verifyResultAccessCode/);
  assert.match(verify, /issueResultGrant/);
  assert.match(verify, /unlockToken/);
  assert.match(verify, /unlocked:\s*true/);
});

type GrantCheck = { ok: true; grant: { grantId: string } } | { ok: false; code: string };

async function loadGrantModules() {
  const auth = (await import(
    pathToFileURL(path.join(root, "artifacts/api-server/src/lib/auth.ts")).href
  )) as { hashAccessCode: (code: string) => Promise<string> };
  const grants = (await import(
    pathToFileURL(path.join(root, "artifacts/api-server/src/lib/result-grants.ts")).href
  )) as {
    issueResultGrant: (p: { patientId: number; resultId: number; sessionPublicId: string | null }) => {
      unlockToken: string;
    };
  };
  const access = (await import(
    pathToFileURL(path.join(root, "artifacts/api-server/src/lib/portal-result-access.ts")).href
  )) as {
    authorizePortalResultGrant: (
      req: { headers: Record<string, string | undefined> },
      resultId: number,
      portalUser: { patientId: number; sessionPublicId?: string },
    ) => GrantCheck;
    PORTAL_RESULT_UNLOCK_HEADER: string;
  };
  const codes = (await import(
    pathToFileURL(path.join(root, "artifacts/api-server/src/lib/result-access-code.ts")).href
  )) as {
    verifyResultAccessCode: (result: { accessCodeHash: string | null }, accessCode: string) => Promise<boolean>;
  };
  return { auth, grants, access, codes };
}

test("2–4. download accepts only a live unlock grant; the raw access code is refused", async () => {
  const { auth, grants, access, codes } = await loadGrantModules();
  const plaintext = "ACE-DOC-TEST-9999";
  const hash = await auth.hashAccessCode(plaintext);

  assert.equal(await codes.verifyResultAccessCode({ accessCodeHash: hash }, plaintext), true);
  assert.equal(await codes.verifyResultAccessCode({ accessCodeHash: hash }, "WRONG-CODE"), false);

  const patient = { patientId: 7, sessionPublicId: "AAAAAAAAAAAAAAAAAAAAAA" };
  assert.deepEqual(access.authorizePortalResultGrant({ headers: {} }, 42, patient), {
    ok: false,
    code: "RESULTS_LOCKED",
    error: "Access code required to view this document.",
  });
  const codeOnly = access.authorizePortalResultGrant(
    { headers: { "x-portal-access-code": plaintext } },
    42,
    patient,
  );
  assert.equal(codeOnly.ok, false, "the correct plaintext code alone never authorizes a document read");

  const { unlockToken } = grants.issueResultGrant({ patientId: 7, resultId: 42, sessionPublicId: patient.sessionPublicId });
  assert.equal(
    access.authorizePortalResultGrant({ headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: unlockToken } }, 42, patient).ok,
    true,
  );

  // 4. A grant for another result cannot authorize the target
  const other = grants.issueResultGrant({ patientId: 7, resultId: 99, sessionPublicId: patient.sessionPublicId });
  const crossResult = access.authorizePortalResultGrant(
    { headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: other.unlockToken } },
    42,
    patient,
  );
  assert.equal(crossResult.ok, false);
});

test("5. unlock grant bound to patient and session — other patient or session denied", async () => {
  const { grants, access } = await loadGrantModules();
  const sid = "BBBBBBBBBBBBBBBBBBBBBB";
  const { unlockToken } = grants.issueResultGrant({ patientId: 10, resultId: 5, sessionPublicId: sid });
  const headers = { [access.PORTAL_RESULT_UNLOCK_HEADER]: unlockToken };
  assert.equal(access.authorizePortalResultGrant({ headers }, 5, { patientId: 10, sessionPublicId: sid }).ok, true);
  assert.equal(access.authorizePortalResultGrant({ headers }, 5, { patientId: 99, sessionPublicId: sid }).ok, false);
  assert.equal(
    access.authorizePortalResultGrant({ headers }, 5, { patientId: 10, sessionPublicId: "CCCCCCCCCCCCCCCCCCCCCC" }).ok,
    false,
  );
});

test("6. portal access requires released status (canPortalAccessResult)", async () => {
  const { canPortalAccessResult } = await import(
    pathToFileURL(path.join(root, "artifacts/api-server/src/lib/result-access.ts")).href
  );
  assert.equal(canPortalAccessResult({ patientId: 1, status: "released" }, 1), true);
  assert.equal(canPortalAccessResult({ patientId: 1, status: "pending" }, 1), false);
  assert.equal(canPortalAccessResult({ patientId: 1, status: "archived" }, 1), false);
  assert.equal(canPortalAccessResult({ patientId: 2, status: "released" }, 1), false);

  const portal = read("artifacts/api-server/src/routes/portal.ts");
  assert.match(portal, /canPortalAccessResult\(result, req\.portalUser!\.patientId\)/);
});

test("7. expired/invalid download token rejected with distinct code", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const fileStart = portal.indexOf('router.get("/portal/file/:token"');
  const fileSlice = portal.slice(fileStart, fileStart + 1200);
  assert.match(fileSlice, /DOWNLOAD_TOKEN_INVALID/);
  assert.match(fileSlice, /Invalid or expired|DOWNLOAD_TOKEN_INVALID_ERROR/);
});

test("8. missing file returns FILE_MISSING without exposing path", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  assert.match(portal, /storedFileExists\(result\.fileName\)/);
  assert.match(portal, /code:\s*"FILE_MISSING"/);
  assert.match(portal, /FILE_MISSING_ERROR/);
  assert.doesNotMatch(portal, /res\.status\(404\).*filePath/);
  const access = read("artifacts/api-server/src/lib/portal-result-access.ts");
  assert.match(access, /temporarily unavailable/);
  assert.doesNotMatch(access, /RESULT_STORAGE_ROOT/);
});

test("9. path traversal rejected by getStoredFilePath", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acerpts-doc-access-"));
  process.env.RESULT_STORAGE_ROOT = tmp;
  const { resetResultStorageCache, getStoredFilePath, normalizeStoredFileKey } = await import(
    "@workspace/db"
  );
  resetResultStorageCache();
  assert.throws(() => normalizeStoredFileKey("../etc/passwd"), /Invalid file name/);
  assert.throws(() => normalizeStoredFileKey("..\\windows\\system32"), /Invalid file name/);
  assert.throws(() => getStoredFilePath("../../outside.pdf"), /Invalid file name/);
  assert.throws(() => getStoredFilePath("C:/Windows/system32/drivers"), /Invalid file name/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("10. FE attaches unlock grant from URL-bound result id; errors are distinct", () => {
  const access = read("artifacts/ace-results-portal/src/lib/portal-results-access.ts");
  assert.match(access, /unlockToken/);
  assert.match(access, /getPortalResultGrantForRequest/);
  assert.match(access, /parsePortalResultIdFromUrl/);
  assert.match(access, /portalDocumentOpenErrorMessage/);
  assert.match(access, /RESULTS_LOCKED/);
  assert.match(access, /UNLOCK_EXPIRED/);
  assert.match(access, /FILE_MISSING/);

  const customFetch = read("lib/api-client-react/src/custom-fetch.ts");
  assert.match(customFetch, /x-portal-result-unlock/);
  assert.doesNotMatch(customFetch, /x-portal-access-code/);
  assert.match(customFetch, /_portalResultGrantGetter\(requestInfo\.url\)/);

  const app = read("artifacts/ace-results-portal/src/App.tsx");
  assert.match(app, /getPortalResultGrantForRequest\(url\)/);

  const resultsPage = read("artifacts/ace-results-portal/src/pages/portal/results.tsx");
  assert.match(resultsPage, /portalDocumentOpenErrorMessage/);
  assert.doesNotMatch(
    resultsPage,
    /Authorization failed or the file is missing\. Try unlocking again\./,
  );
});

test("download route still requires portal auth and never public-lists storage", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const dl = portal.slice(
    portal.indexOf('router.get("/portal/results/:id/download"'),
    portal.indexOf('router.get("/portal/file/:token"'),
  );
  assert.match(dl, /requirePortalAuth/);
  assert.match(dl, /authorizePortalResultGrant\(req, params\.data\.id, req\.portalUser!\)/);
  assert.doesNotMatch(dl, /express\.static/);
  assert.doesNotMatch(dl, /RESULT_STORAGE_ROOT/);
});

test("11. OpenAPI PortalResult + verify contract matches runtime and generated client", () => {
  const openapi = read("lib/api-spec/openapi.yaml");
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const schemas = read("lib/api-client-react/src/generated/api.schemas.ts");
  const zodPortal = read("lib/api-zod/src/generated/types/portalResult.ts");

  const portalResultSchema = openapi.slice(
    openapi.indexOf("    PortalResult:"),
    openapi.indexOf("    PortalOverviewPatient:"),
  );
  assert.match(portalResultSchema, /locked:\s*\n\s*type:\s*boolean/);
  assert.match(portalResultSchema, /hasAccessCode:\s*\n\s*type:\s*boolean/);
  assert.match(
    portalResultSchema,
    /required:\s*\[[^\]]*locked[^\]]*hasAccessCode[^\]]*\]|required:\s*\[[^\]]*hasAccessCode[^\]]*locked[^\]]*\]/,
  );

  const catalog = portal.slice(
    portal.indexOf('router.get("/portal/results"'),
    portal.indexOf('router.get("/portal/medications"'),
  );
  assert.match(catalog, /locked:\s*true/);
  assert.match(catalog, /hasAccessCode:\s*Boolean\(r\.accessCodeHash\)/);

  const verify = portal.slice(
    portal.indexOf('router.post("/portal/verify"'),
    portal.indexOf('router.post("/portal/results/unlock"'),
  );
  assert.match(verify, /resultId/);
  assert.match(verify, /unlockToken/);
  assert.match(verify, /issueResultGrant/);
  assert.match(verify, /expiresAt/);

  assert.match(openapi, /required:\s*\[accessCode,\s*resultId\]/);
  assert.match(openapi, /unlockToken:\s*\{\s*type:\s*string\s*\}/);
  assert.match(openapi, /required:\s*\[unlocked, resultId, unlockToken, expiresAt, identityCapture\]/);

  assert.match(schemas, /export interface PortalResult \{[\s\S]*locked:\s*boolean;[\s\S]*hasAccessCode:\s*boolean;/);
  assert.match(schemas, /export type VerifyPatientAccessBody = \{[\s\S]*resultId:\s*number;/);
  assert.match(schemas, /export type VerifyPatientAccess200 = \{[\s\S]*unlockToken:\s*string;[\s\S]*expiresAt:\s*string;/);
  assert.match(zodPortal, /locked:\s*boolean;/);
  assert.match(zodPortal, /hasAccessCode:\s*boolean;/);
});
