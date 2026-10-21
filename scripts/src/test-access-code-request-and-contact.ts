/**
 * Forgot Access Code with a patient-chosen delivery email, admin per-document code dialog,
 * Staff Desk contact edit, and service-worker document handling.
 * Source/unit tests only — no live DB, no patient data.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  defaultCodeRecipient,
  isValidEmail,
  type AccessCodeRequest,
} from "../../artifacts/ace-results-portal/src/lib/access-code-requests";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function routeSlice(file: string, start: string, end: string) {
  const src = read(file);
  const from = src.indexOf(start);
  assert.ok(from >= 0, `route not found: ${start}`);
  const to = src.indexOf(end, from + start.length);
  return src.slice(from, to > from ? to : undefined);
}

const request = (over: Partial<AccessCodeRequest>): AccessCodeRequest => ({
  requested: true,
  requestedAt: "2026-10-21T08:00:00.000Z",
  email: "other@example.com",
  resultId: 7,
  profileEmail: "profile@example.com",
  ...over,
});

test("recipient defaults to the email the patient asked for, for that document", () => {
  assert.equal(defaultCodeRecipient(request({}), 7, "profile@example.com"), "other@example.com");
  // A different document falls back to the email on file.
  assert.equal(defaultCodeRecipient(request({}), 8, "profile@example.com"), "profile@example.com");
  // Request without a specific document applies to any document.
  assert.equal(defaultCodeRecipient(request({ resultId: null }), 8, "profile@example.com"), "other@example.com");
  assert.equal(defaultCodeRecipient(request({ requested: false }), 7, "profile@example.com"), "profile@example.com");
  assert.equal(defaultCodeRecipient(undefined, 7, null), "");
  assert.ok(isValidEmail("a@b.co"));
  assert.ok(!isValidEmail("not-an-email"));
});

test("portal request validates the delivery email and the document belongs to the patient", () => {
  const handler = routeSlice(
    "artifacts/api-server/src/routes/portal.ts",
    'router.post("/portal/request-access-code"',
    "router.post(",
  );
  assert.match(handler, /requirePortalAuth/);
  assert.match(handler, /isValidRecipientEmail\(deliveryEmail\)/);
  assert.match(handler, /canPortalAccessResult\(requestedResult, req\.portalUser!\.patientId\)/);
  assert.match(handler, /recordAccessCodeRequest\(patient\.id/);
  // Staff still issue the code; the request never emails a code itself.
  assert.doesNotMatch(handler, /issueResultAccessCode|generateAccessCode|sendPortalEmail/);
});

test("request details are stored only when migration 020 exists, and cleared on regenerate", () => {
  const repo = read("lib/db/src/repos/patients.ts");
  assert.match(repo, /COL_LENGTH\(N'dbo\.patients', N'access_code_request_email'\)/);
  assert.match(repo, /if \(!patient \|\| !\(await accessCodeRequestDetailsSchemaReady\(\)\)\)/);
  assert.match(repo, /access_code_request_email = NULL, access_code_request_result_id = NULL/);
  const migration = read("docs/migration/sql/020_patient_access_code_request_email.sql");
  assert.match(migration, /IF DB_NAME\(\) <> N'ACE_ResultsPortal'/);
  assert.match(migration, /IF COL_LENGTH\(N'dbo\.patients', N'access_code_request_email'\) IS NULL/);
  assert.match(migration, /IF COL_LENGTH\(N'dbo\.patients', N'access_code_request_result_id'\) IS NULL/);
});

test("access-code-request endpoint requires code-issuing permission and department scope", () => {
  const handler = routeSlice(
    "artifacts/api-server/src/routes/patients.ts",
    'router.get("/patients/:id/access-code-request"',
    "router.",
  );
  assert.match(handler, /canRegenerateAccessCode\(req\.user!\.role\)/);
  assert.match(handler, /enforceDepartmentPatient\(req, res, patient\.id, patient\.patientHisId\)/);
});

test("contact edit changes only email + mobile, with permission, validation, scope, and audit", () => {
  const handler = routeSlice(
    "artifacts/api-server/src/routes/patients.ts",
    'router.patch("/patients/:id/contact"',
    'router.delete("/patients/:id"',
  );
  assert.match(handler, /canEditPatientContact\(req\.user!\.role\)/);
  assert.match(handler, /isValidRecipientEmail\(nextEmail\)/);
  assert.match(handler, /MOBILE_NUMBER_PATTERN\.test/);
  assert.match(handler, /enforceDepartmentPatient/);
  assert.doesNotMatch(handler, /lastName|firstName|dateOfBirth|middleName/);
  assert.match(handler, /operation: "patient_contact_update"/);
  // Audit records which fields changed, never the values.
  assert.doesNotMatch(handler, /details:[^\n]*nextEmail/);

  const rbac = read("artifacts/api-server/src/lib/rbac.ts");
  assert.match(
    rbac,
    /canEditPatientContact\(role: string\): boolean \{\s*return roleHasPermission\(role, "patients"\) && role !== "physician" && role !== "patient";/,
  );
});

test("Staff Desk regenerate sends to the typed recipient, not always the profile email", () => {
  const page = read("artifacts/ace-results-portal/src/pages/patients/detail.tsx");
  assert.match(page, /const email = docRegenEmail\.trim\(\);/);
  assert.doesNotMatch(page, /patient\?\.email\?\.trim\(\) \|\| docRegenEmail/);
  assert.match(page, /defaultCodeRecipient\(accessCodeRequest, r\.id, patient\.email\)/);
  assert.match(page, /<EditableContactRow[\s\S]*field="email"/);
  assert.match(page, /\/api\/patients\/\$\{patientId\}\/contact/);
});

test("admin dialog issues per-document codes and pre-fills the requested email", () => {
  const dialog = read("artifacts/ace-results-portal/src/components/admin/document-access-codes-dialog.tsx");
  assert.match(dialog, /regenerateDocumentAccessCode\(resultId, email\)/);
  assert.match(dialog, /defaultCodeRecipient\(request, target/);
  assert.match(dialog, /Requested/);
  const lib = read("artifacts/ace-results-portal/src/lib/access-code-requests.ts");
  assert.match(lib, /\/api\/results\/\$\{resultId\}\/regenerate-access-code/);
});

test("portal Forgot Access Code dialog collects the delivery email", () => {
  const dialog = read("artifacts/ace-results-portal/src/components/portal/results-unlock-dialog.tsx");
  assert.match(dialog, /id="accessCodeDeliveryEmail"/);
  assert.match(dialog, /onRequestAccessCode\(deliveryEmail\.trim\(\)\)/);
  const access = read("artifacts/ace-results-portal/src/lib/portal-results-access.ts");
  assert.match(access, /export async function requestPortalAccessCode/);
  assert.match(access, /resultId: input\.resultId/);
});

test("service worker leaves API/document requests to the network and never throws unhandled", () => {
  const sw = read("artifacts/ace-results-portal/public/sw.js");
  assert.match(sw, /url\.pathname\.startsWith\("\/api\/"\)\) return;/);
  assert.match(sw, /fetch\(request\)\.catch\(\(\) => Response\.error\(\)\)/);
});
