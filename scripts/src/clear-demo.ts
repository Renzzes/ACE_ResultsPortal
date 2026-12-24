/**
 * Removes everything scripts/src/seed-demo.ts created: the demo.* accounts, the DEMO-PT-* patients,
 * every portal row hanging off them, and the result PDFs on disk.
 *
 * Scope is by name pattern, never by id range, so a real account or record cannot be swept up by
 * accident. The target database is forced away from the live one the same way the seed does it.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, deleteStoredFile, getPool, initDb, loadRootEnv, sql } from "@workspace/db";
import {
  DEMO_ACCOUNTS,
  DEMO_HIS_PREFIX,
  DEMO_PATIENT_HIS_ID,
  DEMO_PHYSICIANS,
  LIVE_DATABASE_NAME,
  OUR_DOCTOR_NAMES,
  argValue,
  assertDemoSeedAllowed,
} from "./seed-demo";

const DEMO_USERNAMES = [...Object.values(DEMO_ACCOUNTS), ...DEMO_PHYSICIANS].map((account) => account.username);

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
  return (result.recordset ?? []) as Record<string, unknown>[];
}

async function exec(query: string, params: Array<[string, unknown, unknown]> = []): Promise<number> {
  const pool = await getPool();
  const req = pool.request();
  for (const [name, type, value] of params) req.input(name, type as never, value as never);
  const result = await req.query(query);
  return (result.rowsAffected ?? []).reduce((sum, n) => sum + n, 0);
}

const DEMO_PATIENT_SUBQUERY = `(SELECT id FROM dbo.patients WHERE patient_his_id LIKE '${DEMO_HIS_PREFIX}%')`;
const DEMO_RESULT_SUBQUERY = `(SELECT id FROM dbo.results WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY})`;

/** Children before parents: most of these foreign keys are NO ACTION, not CASCADE. */
const STEPS: Array<[string, string]> = [
  ["messages", `DELETE FROM dbo.messages WHERE thread_id IN (SELECT id FROM dbo.message_threads WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY})`],
  ["message_participants", `DELETE FROM dbo.message_participants WHERE thread_id IN (SELECT id FROM dbo.message_threads WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY})`],
  ["message_threads", `DELETE FROM dbo.message_threads WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`],
  ["result_reviews", `DELETE FROM dbo.result_reviews WHERE result_id IN ${DEMO_RESULT_SUBQUERY}`],
  ["result_physicians", `DELETE FROM dbo.result_physicians WHERE result_id IN ${DEMO_RESULT_SUBQUERY}`],
  ["prescription_items", `DELETE FROM dbo.prescription_items WHERE prescription_id IN (SELECT id FROM dbo.prescriptions WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY})`],
  ["prescriptions", `DELETE FROM dbo.prescriptions WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`],
  ["physician_patient_notes", `DELETE FROM dbo.physician_patient_notes WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`],
  ["patient_departments", `DELETE FROM dbo.patient_departments WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`],
  ["patient_physicians", `DELETE FROM dbo.patient_physicians WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`],
  ["notifications", `DELETE FROM dbo.notifications WHERE entity_id IN ${DEMO_RESULT_SUBQUERY} OR recipient_user_id IN (SELECT id FROM dbo.users WHERE username LIKE N'demo.%')`],
  // announcement_targets cascade from announcements.
  ["announcements", `DELETE FROM dbo.announcements WHERE created_by_id IN (SELECT id FROM dbo.users WHERE username LIKE N'demo.%')`],
  ["patient_support_requests", `DELETE FROM dbo.patient_support_requests WHERE patient_his_id LIKE '${DEMO_HIS_PREFIX}%'`],
  ["result_appointment_serves", `DELETE FROM dbo.result_appointment_serves WHERE result_id IN ${DEMO_RESULT_SUBQUERY}`],
  ["results", `DELETE FROM dbo.results WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`],
  ["patients", `DELETE FROM dbo.patients WHERE patient_his_id LIKE '${DEMO_HIS_PREFIX}%'`],
];

async function clear(): Promise<void> {
  loadRootEnv();
  const database = argValue("db", process.env.DB_DEMO_DATABASE ?? "ACE_ResultsPortal_Demo");
  assertDemoSeedAllowed(process.env, database);
  process.env.DB_DATABASE = database;
  await initDb();

  const target = await run(`SELECT @@SERVERNAME AS srv, DB_NAME() AS db`);
  const resolved = String(target[0]?.db ?? "");
  if (resolved.toLowerCase() === LIVE_DATABASE_NAME.toLowerCase()) {
    await closePool();
    throw new Error(`Connection resolved to the live database "${resolved}". Refusing to delete there.`);
  }
  console.log(`Target database: ${String(target[0]?.srv)} / ${resolved}\n`);

  const accounts = await run(`SELECT id, username FROM dbo.users WHERE username LIKE N'demo.%'`);
  const patients = await run(`SELECT COUNT(*) AS total FROM dbo.patients WHERE patient_his_id LIKE @prefix`, [
    ["prefix", sql.NVarChar(64), `${DEMO_HIS_PREFIX}%`],
  ]);
  if (accounts.length === 0 && Number(patients[0]?.total ?? 0) === 0) {
    console.log(`No demo.% accounts and no ${DEMO_HIS_PREFIX}% patients — nothing to remove.`);
    return;
  }
  console.log(`Found ${accounts.length} demo accounts and ${patients[0]?.total ?? 0} demo patients.`);

  const files = await run(`SELECT file_name FROM dbo.results WHERE patient_id IN ${DEMO_PATIENT_SUBQUERY}`);
  let deletedFiles = 0;
  for (const row of files) {
    const fileName = String(row.file_name ?? "");
    if (!fileName) continue;
    try {
      deleteStoredFile(fileName);
      deletedFiles += 1;
    } catch {
      // A missing PDF is not a reason to stop deleting rows.
    }
  }

  for (const [label, query] of STEPS) {
    try {
      const removed = await exec(query);
      console.log(`  ${label.padEnd(24)} ${removed} removed`);
    } catch (err) {
      // A table the demo database never had (e.g. 034 not applied) must not abort cleanup.
      console.log(`  ${label.padEnd(24)} skipped — ${err instanceof Error ? err.message.split("\n")[0] : "unavailable"}`);
    }
  }

  // Our Doctors cards are directory rows, not tenant rows: remove exactly the seeded names.
  const doctorPlaceholders = OUR_DOCTOR_NAMES.map((_, index) => `@d${index}`).join(", ");
  const nameParams: Array<[string, unknown, unknown]> = OUR_DOCTOR_NAMES.map(
    (name, index) => [`d${index}`, sql.NVarChar(150), name] as [string, unknown, unknown],
  );
  try {
    const removed = await exec(
      `DELETE FROM dbo.hospital_doctors WHERE full_name IN (${doctorPlaceholders})`,
      nameParams,
    );
    console.log(`  ${"hospital_doctors".padEnd(24)} ${removed} removed`);
  } catch (err) {
    console.log(`  ${"hospital_doctors".padEnd(24)} skipped — ${err instanceof Error ? err.message.split("\n")[0] : "unavailable"}`);
  }

  const removedUsers = await exec(`DELETE FROM dbo.users WHERE username LIKE N'demo.%'`);
  console.log(`  ${"users".padEnd(24)} ${removedUsers} removed`);

  console.log(`\nDemo tenant removed from ${resolved}. ${deletedFiles} result file(s) deleted from disk.`);
  console.log(`Named accounts cleared: ${DEMO_USERNAMES.join(", ")}, plus demo.pt* patient logins.`);
  console.log(`Primary patient row was ${DEMO_PATIENT_HIS_ID}.`);
}

if (isMainModule()) {
  if (!process.argv.includes("--yes")) {
    console.log(
      [
        "This deletes the demo tenant from the database given by --db (default ACE_ResultsPortal_Demo):",
        `  accounts   every username LIKE 'demo.%' (${DEMO_USERNAMES.length} named logins plus demo.pt*)`,
        `  patients   every patient_his_id LIKE '${DEMO_HIS_PREFIX}%' and their results, reviews, notes,`,
        "             prescriptions, department links, messages, notifications and support requests",
        "  files      the result PDFs under the configured storage root",
        `  refuses    ${LIVE_DATABASE_NAME}, and NODE_ENV=production`,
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
