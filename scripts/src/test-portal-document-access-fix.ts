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

test("1. verify issues unlockToken after valid code (source contract)", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const verifyStart = portal.indexOf('router.post("/portal/verify"');
  const verifyEnd = portal.indexOf('router.post("/portal/results/unlock"');
  const verify = portal.slice(verifyStart, verifyEnd);
  assert.match(verify, /verifyResultAccessCode/);
  assert.match(verify, /signPortalResultUnlockToken/);
  assert.match(verify, /unlockToken/);
  assert.match(verify, /unlocked:\s*true/);
});

test("2–4. download accepts access code or unlock grant; missing/invalid denied", async () => {
  const authPath = path.join(root, "artifacts/api-server/src/lib/auth.ts");
  const accessPath = path.join(root, "artifacts/api-server/src/lib/portal-result-access.ts");
  const codePath = path.join(root, "artifacts/api-server/src/lib/result-access-code.ts");
  const auth = (await import(pathToFileURL(authPath).href)) as {
    hashAccessCode: (code: string) => Promise<string>;
    signPortalResultUnlockToken: (p: { patientId: number; resultId: number }) => string;
    verifyPortalResultUnlockToken: (t: string) => { patientId: number; resultId: number } | null;
  };
  const access = (await import(pathToFileURL(accessPath).href)) as {
    verifyPortalResultAccessCode: (
      req: { headers: Record<string, string | undefined> },
      result: { id: number; accessCodeHash: string | null },
      patientId: number,
    ) => Promise<boolean>;
    PORTAL_ACCESS_CODE_HEADER: string;
    PORTAL_RESULT_UNLOCK_HEADER: string;
  };
  const codes = (await import(pathToFileURL(codePath).href)) as {
    verifyResultAccessCode: (
      result: { accessCodeHash: string | null },
      accessCode: string,
    ) => Promise<boolean>;
  };

  const plaintext = "ACE-DOC-TEST-9999";
  const hash = await auth.hashAccessCode(plaintext);
  const result = { id: 42, accessCodeHash: hash };

  assert.equal(await codes.verifyResultAccessCode(result, plaintext), true);
  assert.equal(await codes.verifyResultAccessCode(result, "WRONG-CODE"), false);

  assert.equal(
    await access.verifyPortalResultAccessCode({ headers: {} }, result, 7),
    false,
  );
  assert.equal(
    await access.verifyPortalResultAccessCode(
      { headers: { [access.PORTAL_ACCESS_CODE_HEADER]: "WRONG-CODE" } },
      result,
      7,
    ),
    false,
  );
  assert.equal(
    await access.verifyPortalResultAccessCode(
      { headers: { [access.PORTAL_ACCESS_CODE_HEADER]: plaintext } },
      result,
      7,
    ),
    true,
  );

  const grant = auth.signPortalResultUnlockToken({ patientId: 7, resultId: 42 });
  assert.ok(auth.verifyPortalResultUnlockToken(grant));
  assert.equal(
    await access.verifyPortalResultAccessCode(
      { headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: grant } },
      result,
      7,
    ),
    true,
  );

  // 4. Code/grant for another result cannot authorize target
  const otherGrant = auth.signPortalResultUnlockToken({ patientId: 7, resultId: 99 });
  assert.equal(
    await access.verifyPortalResultAccessCode(
      { headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: otherGrant } },
      result,
      7,
    ),
    false,
  );
});

test("5. unlock grant bound to patient — other patient denied", async () => {
  const authPath = path.join(root, "artifacts/api-server/src/lib/auth.ts");
  const accessPath = path.join(root, "artifacts/api-server/src/lib/portal-result-access.ts");
  const auth = (await import(pathToFileURL(authPath).href)) as {
    hashAccessCode: (code: string) => Promise<string>;
    signPortalResultUnlockToken: (p: { patientId: number; resultId: number }) => string;
  };
  const access = (await import(pathToFileURL(accessPath).href)) as {
    verifyPortalResultAccessCode: (
      req: { headers: Record<string, string | undefined> },
      result: { id: number; accessCodeHash: string | null },
      patientId: number,
    ) => Promise<boolean>;
    PORTAL_RESULT_UNLOCK_HEADER: string;
  };

  const hash = await auth.hashAccessCode("ACE-DOC-BOUND-1111");
  const result = { id: 5, accessCodeHash: hash };
  const grant = auth.signPortalResultUnlockToken({ patientId: 10, resultId: 5 });
  assert.equal(
    await access.verifyPortalResultAccessCode(
      { headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: grant } },
      result,
      10,
    ),
    true,
  );
  assert.equal(
    await access.verifyPortalResultAccessCode(
      { headers: { [access.PORTAL_RESULT_UNLOCK_HEADER]: grant } },
      result,
      99,
    ),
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
  assert.match(access, /getPortalResultAuthForRequest/);
  assert.match(access, /parsePortalResultIdFromUrl/);
  assert.match(access, /portalDocumentOpenErrorMessage/);
  assert.match(access, /RESULTS_LOCKED/);
  assert.match(access, /FILE_MISSING/);

  const customFetch = read("lib/api-client-react/src/custom-fetch.ts");
  assert.match(customFetch, /x-portal-result-unlock/);
  assert.match(customFetch, /_portalAccessCodeGetter\(url\)/);

  const app = read("artifacts/ace-results-portal/src/App.tsx");
  assert.match(app, /getPortalResultAuthForRequest\(url\)/);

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
  assert.match(dl, /verifyPortalResultAccessCode\(req, result, req\.portalUser!\.patientId\)/);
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
  assert.match(verify, /signPortalResultUnlockToken/);

  assert.match(openapi, /required:\s*\[accessCode,\s*resultId\]/);
  assert.match(openapi, /unlockToken:\s*\{\s*type:\s*string\s*\}/);

  assert.match(schemas, /export interface PortalResult \{[\s\S]*locked:\s*boolean;[\s\S]*hasAccessCode:\s*boolean;/);
  assert.match(schemas, /export type VerifyPatientAccessBody = \{[\s\S]*resultId:\s*number;/);
  assert.match(schemas, /export type VerifyPatientAccess200 = \{[\s\S]*unlockToken:\s*string;/);
  assert.match(zodPortal, /locked:\s*boolean;/);
  assert.match(zodPortal, /hasAccessCode:\s*boolean;/);
});
