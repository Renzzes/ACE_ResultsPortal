/**
 * Admin patient account / record deletion.
 *
 * Two modes with separate grants:
 *   POST /api/patients/delete-accounts  super_admin + medical_records — removes the portal
 *                                       login, keeps dbo.patients and every clinical row.
 *   POST /api/patients/delete-records   super_admin only — irreversible cascade.
 * Both require the literal confirm word "CONFIRM".
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import {
  closePool,
  deleteStoredFile,
  departmentsRepo,
  getPool,
  initDb,
  loadRootEnv,
  messagesRepo,
  notificationsRepo,
  patientDepartmentsRepo,
  patientsRepo,
  physicianNotesRepo,
  resolveStorageRoot,
  resultsRepo,
  sql,
  usersRepo,
  PORTAL_USER_ROLE,
  roleHasPermission,
} from "@workspace/db";
import app from "../../artifacts/api-server/src/app.ts";
import { hashPassword } from "../../artifacts/api-server/src/lib/auth.ts";

loadRootEnv();

const PASSWORD = "DeleteTest1!";
const stamp = Date.now();

let server: Server;
let base = "";
let adminToken = "";
let labToken = "";
let recordsToken = "";
let physicianToken = "";

let labUserId = 0;
let recordsUserId = 0;
let physicianUserId = 0;
let accountPortalUserId = 0;
let clinicalPortalUserId = 0;

let accountPatientId = 0;
let noAccountPatientId = 0;
let clinicalPatientId = 0;

let accountResultId = 0;
let accountResultFile = "";
let clinicalResultId = 0;
let clinicalResultFile = "";
let accountThreadId = 0;
let accountNotificationId = 0;
let clinicalNoteId = 0;
let clinicalCaptureId = 0;

const idsToDelete = {
  patients: [] as number[],
  results: [] as number[],
  users: [] as number[],
  threads: [] as number[],
  captures: [] as number[],
};

async function json(pathname: string, init: RequestInit = {}) {
  const response = await fetch(`${base}${pathname}`, init);
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, data };
}

function authHeaders(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

function deleteBody(patientIds: number[], confirm: unknown = "CONFIRM") {
  const body: Record<string, unknown> = { patientIds };
  if (confirm !== undefined) body.confirm = confirm;
  return JSON.stringify(body);
}

async function countRow(table: string, column: string, value: number): Promise<number> {
  const pool = await getPool();
  const result = await pool
    .request()
    .input("value", sql.Int, value)
    .query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = @value`);
  return Number((result.recordset[0] as { n: number }).n);
}

async function patientRow(patientId: number) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input("id", sql.Int, patientId)
    .query("SELECT id, patient_his_id, portal_user_id FROM dbo.patients WHERE id = @id");
  return result.recordset[0] as { id: number; patient_his_id: string; portal_user_id: number | null } | undefined;
}

function writeStoredResultFile(fileName: string): string {
  const absolute = path.resolve(resolveStorageRoot(), ...fileName.split("/"));
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, Buffer.from("%PDF-1.4\n% admin patient delete fixture\n%%EOF\n"));
  return absolute;
}

/** Insert a result then repoint it at the canonical results/<id>/result.pdf path. */
async function createResultWithFile(input: {
  patientId: number;
  createdById: number;
  hisId: string;
}): Promise<{ id: number; fileName: string }> {
  const inserted = await resultsRepo.insertResult({
    patientId: input.patientId,
    category: "laboratory",
    fileName: `results/${input.patientId}/result.pdf`,
    originalFileName: `${input.hisId}.pdf`,
    fileType: "pdf",
    fileSizeBytes: 120,
    releaseOption: "immediate",
    scheduledReleaseDate: null,
    dateReleased: new Date(),
    status: "released",
    remarks: "admin patient delete test",
    uploadedById: input.createdById,
  });
  const fileName = `results/${inserted.id}/result.pdf`;
  const pool = await getPool();
  await pool
    .request()
    .input("id", sql.Int, inserted.id)
    .input("fileName", sql.NVarChar(260), fileName)
    .query("UPDATE dbo.results SET file_name = @fileName WHERE id = @id");
  return { id: inserted.id, fileName };
}

test("setup fixtures and API server", async () => {
  await initDb();
  server = app.listen(0);
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;

  const adminLogin = await json("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_BOOTSTRAP_USERNAME || "admin",
      password: process.env.ADMIN_BOOTSTRAP_PASSWORD,
      portal: "admin",
    }),
  });
  assert.equal(adminLogin.status, 200);
  adminToken = String(adminLogin.data.accessToken);

  const passwordHash = await hashPassword(PASSWORD);

  const lab = await usersRepo.insertUser({
    username: `pdel-lab-${stamp}`,
    passwordHash,
    firstName: "Pdel",
    lastName: "Lab",
    email: null,
    role: "laboratory",
  });
  labUserId = lab.id;
  idsToDelete.users.push(lab.id);

  const records = await usersRepo.insertUser({
    username: `pdel-records-${stamp}`,
    passwordHash,
    firstName: "Pdel",
    lastName: "Records",
    email: null,
    role: "medical_records",
  });
  recordsUserId = records.id;
  idsToDelete.users.push(records.id);

  const physician = await usersRepo.insertUser({
    username: `pdel-doc-${stamp}`,
    passwordHash,
    firstName: "Pdel",
    lastName: "Doc",
    email: null,
    role: "physician",
  });
  physicianUserId = physician.id;
  idsToDelete.users.push(physician.id);

  for (const user of [lab, records, physician]) {
    const login = await json("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user.username, password: PASSWORD, portal: "staff" }),
    });
    assert.equal(login.status, 200, `login for ${user.username} should succeed`);
    const token = String(login.data.accessToken);
    if (user.id === labUserId) labToken = token;
    else if (user.id === recordsUserId) recordsToken = token;
    else physicianToken = token;
  }

  // The medical_records grant the endpoint relies on is DB-editable; fail loudly if absent.
  assert.equal(roleHasPermission("medical_records", "patients"), true);

  const accountPortal = await usersRepo.insertUser({
    username: `patient:pdel-acc-${stamp}`,
    passwordHash,
    firstName: "Account",
    lastName: "Portal",
    email: `pdel-acc-${stamp}@example.com`,
    role: PORTAL_USER_ROLE,
  });
  accountPortalUserId = accountPortal.id;
  idsToDelete.users.push(accountPortal.id);

  const clinicalPortal = await usersRepo.insertUser({
    username: `patient:pdel-clin-${stamp}`,
    passwordHash,
    firstName: "Clinical",
    lastName: "Portal",
    email: `pdel-clin-${stamp}@example.com`,
    role: PORTAL_USER_ROLE,
  });
  clinicalPortalUserId = clinicalPortal.id;
  idsToDelete.users.push(clinicalPortal.id);

  const accountPatient = await patientsRepo.insertPatient({
    patientHisId: `PDEL-ACC-${stamp}`,
    lastName: "Portal",
    firstName: "Account",
    middleName: null,
    dateOfBirth: "1990-01-01",
    mobileNumber: null,
    email: `pdel-acc-${stamp}@example.com`,
    accessCodeHash: passwordHash,
    createdById: records.id,
    portalUserId: accountPortal.id,
  });
  accountPatientId = accountPatient.id;
  idsToDelete.patients.push(accountPatient.id);

  const noAccountPatient = await patientsRepo.insertPatient({
    patientHisId: `PDEL-NOACC-${stamp}`,
    lastName: "Portal",
    firstName: "Noaccount",
    middleName: null,
    dateOfBirth: "1991-02-02",
    mobileNumber: null,
    email: null,
    accessCodeHash: passwordHash,
    createdById: records.id,
  });
  noAccountPatientId = noAccountPatient.id;
  idsToDelete.patients.push(noAccountPatient.id);

  const clinicalPatient = await patientsRepo.insertPatient({
    patientHisId: `PDEL-CLIN-${stamp}`,
    lastName: "Portal",
    firstName: "Clinical",
    middleName: null,
    dateOfBirth: "1992-03-03",
    mobileNumber: null,
    email: `pdel-clin-${stamp}@example.com`,
    accessCodeHash: passwordHash,
    createdById: records.id,
    portalUserId: clinicalPortal.id,
  });
  clinicalPatientId = clinicalPatient.id;
  idsToDelete.patients.push(clinicalPatient.id);

  const departments = await departmentsRepo.listDepartments({ activeOnly: true });
  const medicalRecords = departments.find((row) => row.code === "medical_records");
  assert.ok(medicalRecords, "medical_records department must exist");
  for (const patientId of [accountPatientId, noAccountPatientId, clinicalPatientId]) {
    await patientDepartmentsRepo.ensureMembership({
      patientId,
      departmentId: medicalRecords!.id,
      registeredById: records.id,
    });
  }

  const accountResult = await createResultWithFile({
    patientId: accountPatientId,
    createdById: records.id,
    hisId: `PDEL-ACC-${stamp}`,
  });
  accountResultId = accountResult.id;
  accountResultFile = accountResult.fileName;
  idsToDelete.results.push(accountResult.id);
  writeStoredResultFile(accountResult.fileName);

  const clinicalResult = await createResultWithFile({
    patientId: clinicalPatientId,
    createdById: records.id,
    hisId: `PDEL-CLIN-${stamp}`,
  });
  clinicalResultId = clinicalResult.id;
  clinicalResultFile = clinicalResult.fileName;
  idsToDelete.results.push(clinicalResult.id);
  writeStoredResultFile(clinicalResult.fileName);

  // Conversation owned by the patient login: created_by_id is NOT NULL, so it must be removed
  // with the user — this is the row that makes a naive "delete the users row" fail.
  const thread = await messagesRepo.createThread({
    subject: `PDEL thread ${stamp}`,
    patientId: accountPatientId,
    createdById: accountPortal.id,
    participantUserIds: [accountPortal.id, records.id],
    firstMessageBody: "Requesting a copy of my result.",
  });
  accountThreadId = thread.thread.id;
  idsToDelete.threads.push(thread.thread.id);

  const notification = await notificationsRepo.insertNotification({
    recipientUserId: accountPortal.id,
    type: "result_released",
    title: "Result available",
    body: "A new result is available in the portal.",
    entityType: "result",
    entityId: accountResult.id,
  });
  accountNotificationId = notification.id;

  const note = await physicianNotesRepo.createNote({
    patientId: clinicalPatientId,
    physicianId: physician.id,
    bodyHtml: "<p>PDEL clinical note</p>",
    bodyText: "PDEL clinical note",
  });
  clinicalNoteId = note.id;

  // Sealed-evidence rows are FK'd to the patient (SET_NULL) but also keyed by HIS id,
  // so a pending capture plus a HIS-id-only capture must both disappear.
  const pool = await getPool();
  const capture = await pool
    .request()
    .input("grantId", sql.Char(22), `pdelcap${stamp}`.padEnd(22, "0").slice(0, 22))
    .input("patientId", sql.Int, clinicalPatientId)
    .input("patientHisId", sql.NVarChar(64), `PDEL-CLIN-${stamp}`)
    .input("resultLabel", sql.NVarChar(260), "pdel-clin.pdf")
    .query(`
      INSERT INTO dbo.identity_captures
        (grant_id, patient_id, patient_his_id, result_label, status, unlock_ip_address)
      OUTPUT INSERTED.id
      VALUES (@grantId, @patientId, @patientHisId, @resultLabel, 'pending', '127.0.0.1')
    `);
  clinicalCaptureId = Number((capture.recordset[0] as { id: number }).id);

  const orphans = await pool
    .request()
    .input("grantId", sql.Char(22), `pdleor${stamp}`.padEnd(22, "0").slice(0, 22))
    .input("patientHisId", sql.NVarChar(64), `PDEL-CLIN-${stamp}`)
    .query(`
      INSERT INTO dbo.identity_captures
        (grant_id, patient_id, patient_his_id, result_label, status, unlock_ip_address)
      OUTPUT INSERTED.id
      VALUES (@grantId, NULL, @patientHisId, 'pdel-orphan.pdf', 'pending', '127.0.0.1')
    `);
  const orphanId = Number((orphans.recordset[0] as { id: number }).id);
  idsToDelete.captures.push(clinicalCaptureId, orphanId);
});

test("1 — anonymous and non-authorized staff cannot delete patient accounts", async () => {
  const anonymous = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: deleteBody([accountPatientId]),
  });
  assert.equal(anonymous.status, 401);

  const lab = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(labToken),
    body: deleteBody([accountPatientId]),
  });
  assert.equal(lab.status, 403);

  const doc = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(physicianToken),
    body: deleteBody([accountPatientId]),
  });
  assert.equal(doc.status, 403);

  assert.ok(await patientRow(accountPatientId));
  assert.ok(await usersRepo.findUserById(accountPortalUserId));
});

test("2 — medical_records may not use the irreversible record delete", async () => {
  const denied = await json("/api/patients/delete-records", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: deleteBody([clinicalPatientId]),
  });
  assert.equal(denied.status, 403);
  assert.ok(await patientRow(clinicalPatientId));
  assert.equal(await countRow("dbo.results", "patient_id", clinicalPatientId), 1);
});

test("3 — the literal confirmation word is required", async () => {
  const missing = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: JSON.stringify({ patientIds: [accountPatientId] }),
  });
  assert.equal(missing.status, 400);

  const lowercase = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: deleteBody([accountPatientId], "confirm"),
  });
  assert.equal(lowercase.status, 400);

  const empty = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: deleteBody([]),
  });
  assert.equal(empty.status, 400);

  const nonInteger = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: deleteBody([1.5]),
  });
  assert.equal(nonInteger.status, 400);

  const wildcard = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: JSON.stringify({ patientIds: "*", confirm: "CONFIRM" }),
  });
  assert.equal(wildcard.status, 400);

  assert.ok(await usersRepo.findUserById(accountPortalUserId));
});

test("4 — account delete removes the login and its rows but keeps patient data", async () => {
  const pool = await getPool();
  await pool
    .request()
    .input("userId", sql.Int, accountPortalUserId)
    .input("hash", sql.Char(64), "a".repeat(64))
    .input("publicId", sql.Char(22), `pdelsess${stamp}`.padEnd(22, "0").slice(0, 22))
    .query(`
      INSERT INTO dbo.auth_sessions (user_id, refresh_token_hash, expires_at, public_id, portal)
      VALUES (@userId, @hash, DATEADD(day, 1, SYSDATETIMEOFFSET()), @publicId, 'patient')
    `);

  const deleted = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: deleteBody([accountPatientId]),
  });
  assert.equal(deleted.status, 200);
  const outcome = deleted.data as {
    deleted: Array<{ patientId: number; counts?: Record<string, number> }>;
    skipped: unknown[];
    failed: unknown[];
  };
  assert.equal(outcome.failed.length, 0);
  assert.equal(outcome.skipped.length, 0);
  assert.equal(outcome.deleted[0]?.patientId, accountPatientId);
  assert.equal(outcome.deleted[0]?.counts?.["dbo.users"], 1);

  assert.equal(await usersRepo.findUserById(accountPortalUserId), undefined);
  assert.equal(await countRow("dbo.auth_sessions", "user_id", accountPortalUserId), 0);
  assert.equal(await countRow("dbo.notifications", "recipient_user_id", accountPortalUserId), 0);
  assert.equal(await countRow("dbo.messages", "sender_user_id", accountPortalUserId), 0);
  assert.equal(await countRow("dbo.message_participants", "user_id", accountPortalUserId), 0);
  assert.equal(await countRow("dbo.message_threads", "id", accountThreadId), 0);

  const patient = await patientRow(accountPatientId);
  assert.ok(patient, "patient row must survive an account delete");
  assert.equal(patient!.portal_user_id, null);
  assert.equal(await countRow("dbo.results", "patient_id", accountPatientId), 1);
  assert.equal(
    fs.existsSync(path.resolve(resolveStorageRoot(), ...accountResultFile.split("/"))),
    true,
    "account delete must not unlink result files",
  );
});

test("5 — a patient with no portal account is skipped, not failed", async () => {
  const deleted = await json("/api/patients/delete-accounts", {
    method: "POST",
    headers: authHeaders(recordsToken),
    body: deleteBody([noAccountPatientId, accountPatientId]),
  });
  assert.equal(deleted.status, 200);
  const outcome = deleted.data as {
    deleted: Array<{ patientId: number }>;
    skipped: Array<{ patientId: number; reason?: string }>;
    failed: unknown[];
  };
  assert.equal(outcome.failed.length, 0);
  assert.equal(outcome.deleted.length, 0, "account was already removed in test 4");
  const skipped = outcome.skipped.find((row) => row.patientId === noAccountPatientId);
  assert.ok(skipped);
  assert.match(String(skipped!.reason), /No portal account/);
  assert.ok(await patientRow(noAccountPatientId));
});

test("6 — unknown patient ids are skipped", async () => {
  const deleted = await json("/api/patients/delete-records", {
    method: "POST",
    headers: authHeaders(adminToken),
    body: deleteBody([2_000_000_000 + (stamp % 1000)]),
  });
  assert.equal(deleted.status, 200);
  const outcome = deleted.data as { skipped: Array<{ reason?: string }>; failed: unknown[] };
  assert.equal(outcome.failed.length, 0);
  assert.match(String(outcome.skipped[0]?.reason), /not found/);
});

test("7 — record delete removes the patient and every dependent row plus files", async () => {
  const resultAbsolute = path.resolve(resolveStorageRoot(), ...clinicalResultFile.split("/"));
  assert.equal(fs.existsSync(resultAbsolute), true);

  const deleted = await json("/api/patients/delete-records", {
    method: "POST",
    headers: authHeaders(adminToken),
    body: deleteBody([clinicalPatientId]),
  });
  assert.equal(deleted.status, 200);
  const outcome = deleted.data as {
    deleted: Array<{ patientId: number; counts?: Record<string, number> }>;
    failed: unknown[];
  };
  assert.equal(outcome.failed.length, 0);
  assert.equal(outcome.deleted[0]?.counts?.["dbo.patients"], 1);
  assert.equal(outcome.deleted[0]?.counts?.["dbo.results"], 1);
  assert.equal(outcome.deleted[0]?.counts?.["dbo.identity_captures"], 2);
  assert.equal(outcome.deleted[0]?.counts?.["dbo.physician_patient_notes"], 1);

  assert.equal(await patientRow(clinicalPatientId), undefined);
  assert.equal(await usersRepo.findUserById(clinicalPortalUserId), undefined);
  assert.equal(await countRow("dbo.results", "patient_id", clinicalPatientId), 0);
  assert.equal(await countRow("dbo.identity_captures", "patient_id", clinicalPatientId), 0);
  assert.equal(await countRow("dbo.physician_patient_notes", "patient_id", clinicalPatientId), 0);
  assert.equal(fs.existsSync(resultAbsolute), false, "result bytes must be unlinked");
  assert.equal(fs.existsSync(path.dirname(resultAbsolute)), false, "empty result folder must be removed");
});

test("8 — deleting a record twice reports skipped, never a partial failure", async () => {
  const again = await json("/api/patients/delete-records", {
    method: "POST",
    headers: authHeaders(adminToken),
    body: deleteBody([clinicalPatientId]),
  });
  assert.equal(again.status, 200);
  const outcome = again.data as { deleted: unknown[]; skipped: unknown[]; failed: unknown[] };
  assert.equal(outcome.deleted.length, 0);
  assert.equal(outcome.failed.length, 0);
  assert.equal(outcome.skipped.length, 1);
});

test("9 — admin patients page wires both delete modes with a typed confirmation", () => {
  const page = fs.readFileSync(
    new URL("../../artifacts/ace-results-portal/src/pages/admin/patients.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /deletePatientAccounts/);
  assert.match(page, /deletePatientRecords/);
  assert.match(page, /CONFIRM/);

  const api = fs.readFileSync(
    new URL("../../artifacts/ace-results-portal/src/lib/admin-api.ts", import.meta.url),
    "utf8",
  );
  assert.match(api, /\/api\/patients\/delete-accounts/);
  assert.match(api, /\/api\/patients\/delete-records/);
});

test("10 — staff and doctor pages use revoke wording, not delete", () => {
  const manager = fs.readFileSync(
    new URL("../../artifacts/ace-results-portal/src/components/admin/accounts-manager.tsx", import.meta.url),
    "utf8",
  );
  assert.match(manager, /Revoke account/);
  assert.equal(/deleteUser\(/.test(manager), false);

  const auth = fs.readFileSync(
    new URL("../../artifacts/api-server/src/routes/auth.ts", import.meta.url),
    "utf8",
  );
  assert.match(auth, /ACCOUNT_REVOKED/);
});

after(async () => {
  const pool = await getPool();
  for (const id of idsToDelete.captures) {
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.identity_captures WHERE id = @id").catch(() => undefined);
  }
  for (const id of idsToDelete.threads) {
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.message_threads WHERE id = @id").catch(() => undefined);
  }
  if (accountNotificationId) {
    await pool
      .request()
      .input("id", sql.Int, accountNotificationId)
      .query("DELETE FROM dbo.notifications WHERE id = @id")
      .catch(() => undefined);
  }
  if (clinicalNoteId) {
    await pool
      .request()
      .input("id", sql.Int, clinicalNoteId)
      .query("DELETE FROM dbo.physician_patient_notes WHERE id = @id")
      .catch(() => undefined);
  }
  for (const id of idsToDelete.results) {
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.result_physicians WHERE result_id = @id").catch(() => undefined);
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.results WHERE id = @id").catch(() => undefined);
    deleteStoredFile(`results/${id}/result.pdf`);
  }
  for (const id of idsToDelete.patients) {
    if (!id) continue;
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.patient_departments WHERE patient_id = @id").catch(() => undefined);
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.patient_physicians WHERE patient_id = @id").catch(() => undefined);
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.patients WHERE id = @id").catch(() => undefined);
  }
  for (const id of idsToDelete.users) {
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.auth_sessions WHERE user_id = @id").catch(() => undefined);
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.users WHERE id = @id").catch(() => undefined);
  }
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await closePool();
});
