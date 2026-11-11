/**
 * One email per patient: the hospital record (dbo.patients.email, edited by staff) and the
 * portal login (dbo.users.email) always hold the same address, and registration reuses the
 * email staff already entered without ever showing it in full on the public page.
 * No database: parsing is exercised directly, wiring is pinned in source.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

process.env.JWT_SECRET ||= "test-jwt-secret-patient-email-sync-0123456789";
const verify = await import("../../artifacts/api-server/src/lib/portal-his-verify.ts");
const auth = await import("../../artifacts/api-server/src/lib/auth.ts");

const PASSWORD = "Portal#2026a";

test("registration can use the email on file without sending any email", () => {
  assert.deepEqual(
    verify.parseRegisterPortalAccountBody({
      registrationToken: "token",
      useEmailOnFile: true,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    }),
    { registrationToken: "token", email: null, password: PASSWORD, confirmPassword: PASSWORD },
  );
  const different = verify.parseRegisterPortalAccountBody({
    registrationToken: "token",
    email: "New.Address@Example.com",
    confirmEmail: "new.address@example.com",
    password: PASSWORD,
    confirmPassword: PASSWORD,
  });
  assert.equal(different?.email, "new.address@example.com", "a different email is accepted and normalised");
  assert.equal(
    verify.parseRegisterPortalAccountBody({ registrationToken: "token", password: PASSWORD, confirmPassword: PASSWORD }),
    null,
    "without the on-file choice an email is required",
  );
  assert.equal(
    verify.parseRegisterPortalAccountBody({
      registrationToken: "token",
      email: "a@example.com",
      confirmEmail: "b@example.com",
      password: PASSWORD,
      confirmPassword: PASSWORD,
    }),
    null,
  );
});

test("the public verify step only ever reveals a masked email", () => {
  assert.equal(auth.maskEmail("juan.delacruz@gmail.com"), "j***@gmail.com");
  const lib = read("artifacts/api-server/src/lib/portal-his-verify.ts");
  assert.match(lib, /maskedEmailOnFile: maskEmail\(emailOnFile\)/);
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  const route = portal.slice(portal.indexOf('router.post("/portal/verify-identity"'), portal.indexOf("const identityDocumentLimiter"));
  assert.match(route, /emailOnFile: result\.maskedEmailOnFile/);
  assert.doesNotMatch(route, /\.email\b/, "the verify route never reads a full email");

  const register = read("artifacts/api-server/src/lib/portal-his-verify.ts");
  assert.match(register, /if \(email == null\) return \{ ok: false, kind: "email_required" \}/, "a brand-new record must type an email");
  assert.match(register, /input\.email == null && !existingPatient\.email\?\.trim\(\)/);
});

test("every staff email edit is checked for duplicates and written to the portal login too", () => {
  const routes = read("artifacts/api-server/src/routes/patients.ts");
  assert.doesNotMatch(
    routes,
    /patientsRepo\.updatePatient\([^)]*email/,
    "no staff route writes the hospital-record email alone",
  );
  for (const [start, end] of [
    ['router.patch("/patients/:id"', 'router.patch("/patients/:id/contact"'],
    ['router.patch("/patients/:id/contact"', 'router.delete("/patients/:id"'],
    ['router.post("/patients/:id/email-diagnostic-access-code"', "\nrouter."],
  ] as const) {
    const from = routes.indexOf(start);
    const slice = routes.slice(from, routes.indexOf(end, from + start.length));
    assert.match(slice, /patientEmailTaken\(existing, /, `${start} refuses another person's email`);
    assert.match(slice, /updateContactWithPortalLogin\(/, `${start} keeps the portal login in step`);
  }

  const repo = read("lib/db/src/repos/patients.ts");
  const sync = repo.slice(repo.indexOf("export async function updateContactWithPortalLogin"), repo.indexOf("export async function touchUpdatedAt"));
  assert.match(sync, /withTransaction\(async \(tx\) =>/);
  assert.equal(sync.match(/request\(tx\)/g)?.length, 2, "both updates share one transaction");
  assert.match(sync, /INNER JOIN dbo\.patients p ON p\.portal_user_id = u\.id/);
  assert.match(sync, /u\.role = N'patient'/, "never touches a staff account's email");

  const guard = read("artifacts/api-server/src/lib/patient-email.ts");
  assert.match(guard, /otherPatient && otherPatient\.id !== patient\.id/);
  assert.match(guard, /otherUser && otherUser\.id !== patient\.portalUserId/);
});

test("the patient's own profile edit already keeps both copies in step", () => {
  const profile = read("artifacts/api-server/src/lib/portal-profile.ts");
  assert.match(profile, /deps\.updatePatientContact\(resolved\.patient\.id, contactPatch\)/);
  assert.match(profile, /deps\.updateUserEmail\(resolved\.portalUser\.id, nextEmail\)/);
});

test("the registration form offers the masked email on file first", () => {
  const page = read("artifacts/ace-results-portal/src/pages/register.tsx");
  assert.match(page, /Use the email on file/);
  assert.match(page, /Use a different email/);
  assert.match(page, /useEmailOnFile: true/);
  assert.match(page, /emailForm\.setValue\("useEmailOnFile", onFile != null/);
});
