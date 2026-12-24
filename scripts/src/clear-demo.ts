/**
 * Removes everything scripts/src/seed-demo.ts created: the four demo.* accounts, the demo patient,
 * their portal-side rows, and the result PDFs on disk. Scoped by username and by the demo patient's
 * HIS id, so it cannot touch a real account. Refuses to run when NODE_ENV=production.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, deleteStoredFile, getPool, initDb, loadRootEnv, sql } from "@workspace/db";
import { DEMO_ACCOUNTS, DEMO_PATIENT_HIS_ID } from "./seed-demo";

const DEMO_USERNAMES = Object.values(DEMO_ACCOUNTS).map((account) => account.username);

function assertDemoClearAllowed(env = process.env): void {
  if ((env.NODE_ENV ?? "").toLowerCase() === "production") {
    throw new Error("The demo tenant cleanup is development-only and must not run in production.");
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

async function run(query: string, params: Array<[string, unknown, unknown]> = []): Promise<Record<string, unknown>[]> {
  const pool = await getPool();
  const req = pool.request();
  for (const [name, type, value] of params) req.input(name, type as never, value as never);
  const result = await req.query(query);
  return result.recordset as Record<string, unknown>[];
}

async function exec(query: string, params: Array<[string, unknown, unknown]> = []): Promise<number> {
  const pool = await getPool();
  const req = pool.request();
  for (const [name, type, value] of params) req.input(name, type as never, value as never);
  const result = await req.query(query);
  return (result.rowsAffected ?? []).reduce((sum, n) => sum + n, 0);
}

/** Deletes child rows for the demo patient and demo staff, then the accounts themselves. */
async function clear(): Promise<void> {
  loadRootEnv();
  assertDemoClearAllowed();
  await initDb();

  const target = await run(`SELECT @@SERVERNAME AS srv, DB_NAME() AS db`);
  console.log(`Target database: ${String(target[0]?.srv)} / ${String(target[0]?.db)}\n`);

  const users = await run(
    `SELECT id, username FROM dbo.users WHERE username IN (${DEMO_USERNAMES.map((_, i) => `@u${i}`).join(", ")})`,
    DEMO_USERNAMES.map((username, i) => [`u${i}`, sql.NVarChar(64), username] as [string, unknown, unknown]),
  );
  if (users.length === 0) {
    console.log("No demo.* accounts found — nothing to remove.");
    return;
  }
  const userIds = users.map((row) => Number(row.id));
  const idList = userIds.join(",");

  const patients = await run(`SELECT id FROM dbo.patients WHERE patient_his_id = @hisId`, [
    ["hisId", sql.NVarChar(64), DEMO_PATIENT_HIS_ID],
  ]);
  const patientIds = patients.map((row) => Number(row.id));
  const patientList = patientIds.length > 0 ? patientIds.join(",") : "0";

  const results = await run(
    `SELECT id, file_name FROM dbo.results WHERE patient_id IN (${patientList})`,
  );
  for (const row of results) {
    const fileName = String(row.file_name ?? "");
    if (fileName) deleteStoredFile(fileName);
  }

  const steps: Array<[string, string, Array<[string, unknown, unknown]>]> = [
    [
      "message_threads",
      // messages and message_participants cascade from the thread.
      `DELETE FROM dbo.message_threads WHERE patient_id IN (${patientList}) OR created_by_id IN (${idList})`,
      [],
    ],
    [
      "result_reviews",
      `DELETE FROM dbo.result_reviews WHERE result_id IN (SELECT id FROM dbo.results WHERE patient_id IN (${patientList}))`,
      [],
    ],
    [
      "result_physicians",
      `DELETE FROM dbo.result_physicians WHERE result_id IN (SELECT id FROM dbo.results WHERE patient_id IN (${patientList}))`,
      [],
    ],
    [
      "prescription_items",
      `DELETE FROM dbo.prescription_items WHERE prescription_id IN (SELECT id FROM dbo.prescriptions WHERE patient_id IN (${patientList}))`,
      [],
    ],
    ["prescriptions", `DELETE FROM dbo.prescriptions WHERE patient_id IN (${patientList})`, []],
    ["physician_patient_notes", `DELETE FROM dbo.physician_patient_notes WHERE patient_id IN (${patientList})`, []],
    ["patient_departments", `DELETE FROM dbo.patient_departments WHERE patient_id IN (${patientList})`, []],
    [
      "patient_physicians",
      `DELETE FROM dbo.patient_physicians WHERE patient_id IN (${patientList}) OR physician_id IN (${idList})`,
      [],
    ],
    [
      "notifications",
      `DELETE FROM dbo.notifications WHERE recipient_user_id IN (${idList})`,
      [],
    ],
    [
      "announcement_targets",
      `DELETE FROM dbo.announcement_targets WHERE announcement_id IN (SELECT id FROM dbo.announcements WHERE created_by_id IN (${idList}))`,
      [],
    ],
    ["announcements", `DELETE FROM dbo.announcements WHERE created_by_id IN (${idList})`, []],
    [
      "result_appointment_serves",
      `DELETE FROM dbo.result_appointment_serves WHERE result_id IN (SELECT id FROM dbo.results WHERE patient_id IN (${patientList}))`,
      [],
    ],
    ["results", `DELETE FROM dbo.results WHERE patient_id IN (${patientList})`, []],
    ["patients", `DELETE FROM dbo.patients WHERE id IN (${patientList})`, []],
    [
      "hospital_doctors",
      `DELETE FROM dbo.hospital_doctors WHERE full_name LIKE N'Dr. Demo %'`,
      [],
    ],
    ["users", `DELETE FROM dbo.users WHERE username IN (${DEMO_USERNAMES.map((_, i) => `@u${i}`).join(", ")})`,
      DEMO_USERNAMES.map((username, i) => [`u${i}`, sql.NVarChar(64), username] as [string, unknown, unknown])],
  ];

  for (const [label, query, params] of steps) {
    try {
      const removed = await exec(query, params);
      console.log(`  ${label.padEnd(24)} ${removed} removed`);
    } catch (err) {
      // A missing optional table (e.g. hospital_doctors before migration 034) must not abort cleanup.
      console.log(`  ${label.padEnd(24)} skipped — ${err instanceof Error ? err.message.split("\n")[0] : "unavailable"}`);
    }
  }

  console.log(`\nRemoved ${users.length} demo account(s): ${users.map((row) => String(row.username)).join(", ")}.`);
  console.log(`${results.length} result file(s) deleted from disk.`);
}

if (isMainModule()) {
  if (!process.argv.includes("--yes")) {
    console.log(
      [
        "This deletes the demo tenant from the portal database your .env points at:",
        `  accounts   ${DEMO_USERNAMES.join(", ")}`,
        `  patient    patient_his_id = ${DEMO_PATIENT_HIS_ID} and every result, review, note,`,
        "             prescription, message, notification and announcement attached to it",
        "  files      the result PDFs under the configured storage root",
        'Re-run with "--yes" to proceed.',
      ].join("\n"),
    );
    process.exit(1);
  }
  clear()
    .catch(async (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      await closePool().catch(() => undefined);
      process.exit(1);
    })
    .then(() => closePool().catch(() => undefined));
}
