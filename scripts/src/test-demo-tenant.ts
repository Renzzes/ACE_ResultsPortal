/**
 * Guard rails for the bulk demo tenant (seed-demo.ts / clear-demo.ts).
 * Source-contract tests plus the production and live-database refusals — no connection is opened.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SEED = "scripts/src/seed-demo.ts";
const CLEAR = "scripts/src/clear-demo.ts";

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

test("both demo scripts refuse production and the live database", async () => {
  const seed = await import("./seed-demo.ts");
  assert.throws(
    () => seed.assertDemoSeedAllowed({ NODE_ENV: "production" }, seed.DEFAULT_DEMO_DATABASE),
    /development-only/,
    "seed refuses production",
  );
  assert.throws(
    () => seed.assertDemoSeedAllowed({ NODE_ENV: "development" }, seed.LIVE_DATABASE_NAME),
    /Refusing to seed the live database/,
    "the live database name is never an acceptable target",
  );
  assert.throws(
    () => seed.assertDemoSeedAllowed({ NODE_ENV: "development" }, "Demo; DROP TABLE x"),
    /Unacceptable demo database name/,
    "the target name cannot carry SQL syntax",
  );
  assert.doesNotThrow(() => seed.assertDemoSeedAllowed({ NODE_ENV: "development" }, seed.DEFAULT_DEMO_DATABASE));
  assert.equal(seed.DEFAULT_DEMO_DATABASE, "ACE_ResultsPortal_Demo");
  assert.equal(seed.LIVE_DATABASE_NAME, "ACE_ResultsPortal");

  const clear = read(CLEAR);
  assert.match(clear, /assertDemoSeedAllowed\(process\.env, database\)/, "cleanup uses the same target guard");
  assert.match(clear, /Refusing to delete there/, "cleanup re-checks DB_NAME() after connecting");
});

test("the seed overrides the configured database instead of trusting .env", () => {
  const source = read(SEED);
  assert.match(source, /process\.env\.DB_DATABASE = database;/);
  assert.match(source, /const resolved = String\(target\[0\]\?\.db \?\? ""\)/);
  assert.match(source, /if \(resolved\.toLowerCase\(\) === LIVE_DATABASE_NAME\.toLowerCase\(\)\)/);
  assert.match(source, /Aborting before any write/);
});

test("every demo credential is namespaced so it cannot collide with a real account", async () => {
  const seed = await import("./seed-demo.ts");
  const accounts = [...Object.values(seed.DEMO_ACCOUNTS), ...seed.DEMO_PHYSICIANS];
  assert.equal(accounts.length, 12, "5 staff-side, 6 physician logins, 1 named patient");
  assert.deepEqual(
    [...new Set(accounts.map((account) => account.role))].sort(),
    ["endoscopy", "laboratory", "medical_records", "patient", "physician", "radiology", "super_admin"],
  );
  for (const account of accounts) {
    assert.ok(account.username.startsWith("demo."), `${account.username} must be namespaced`);
    assert.match(account.email, /@example\.com$/, "demo mail never routes to a real domain");
  }
  assert.equal(seed.DEMO_PATIENT_HIS_ID, "DEMO-PT-0001");
  assert.equal(seed.DEMO_HIS_PREFIX, "DEMO-PT-");
  // /portal/verify rejects anything longer than 32 characters.
  assert.ok(seed.DEMO_ACCESS_CODE.length <= 32);
  assert.ok(seed.DEMO_PASSWORD.length >= 8, "staff logins keep the eight-character policy");
  for (const name of seed.OUR_DOCTOR_NAMES) assert.ok(name.startsWith("Dr. "), name);
});

test("the demo scripts never reach for the read-only HIS database", () => {
  for (const rel of [SEED, CLEAR]) {
    const source = read(rel);
    assert.equal(
      /getHisPool|hisRequest|checkHisConnectivity|loadHospitalDatabaseName|isHospitalUnavailableError/.test(source),
      false,
      `${rel} must not open a HIS connection`,
    );
    assert.equal(/getSchedulerPool|schedulerRequest|closeSchedulerPool/.test(source), false, `${rel} must not open the scheduler`);
    assert.equal(/CREATE TABLE|ALTER TABLE|DROP TABLE/.test(source), false, "no runtime DDL");
  }
});

test("the scale presets reach live-looking volume", async () => {
  const seed = await import("./seed-demo.ts");
  const names = Object.keys(seed.DEMO_SCALES);
  assert.deepEqual(names, ["light", "realistic", "heavy"]);
  const realistic = seed.DEMO_SCALES.realistic;
  assert.equal(realistic.patients, 120);
  assert.equal(realistic.months, 6);
  const midDocs = (realistic.documentsPerPatient[0] + realistic.documentsPerPatient[1]) / 2;
  assert.ok(realistic.patients * midDocs >= 600, "enough documents to fill and paginate every list");
  assert.ok(realistic.threads >= 20 && realistic.auditRows >= 200, "admin charts need a curve");
  assert.ok(seed.DEMO_SCALES.heavy.patients > realistic.patients);
  assert.ok(seed.DEMO_SCALES.light.patients < realistic.patients);
});

test("generated patients and documents stay inside the portal constraints", async () => {
  const seed = await import("./seed-demo.ts");
  const scale = seed.DEMO_SCALES.light;
  const patients = seed.buildPatientRows(scale);
  assert.equal(patients.length, scale.patients);
  assert.equal(patients[0]!.hisId, seed.DEMO_PATIENT_HIS_ID);
  const hisIds = new Set(patients.map((patient) => patient.hisId));
  assert.equal(hisIds.size, patients.length, "HIS ids are unique — dbo.patients has a unique index");
  for (const patient of patients) {
    assert.match(patient.hisId, /^DEMO-PT-\d{4}$/);
    assert.ok(patient.lastName.length > 0 && patient.firstName.length > 0);
    assert.ok(patient.email.length <= 255 && patient.mobile.length <= 32);
    // Registration reads both halves of the encoded email column.
    if (patient.username) assert.match(patient.email, /^demo\.(pt\d{3}|patient)\n.+@example\.com$/);
  }

  const docs = seed.planDocuments(patients, scale);
  const allowedCategories = new Set([
    "laboratory", "radiology", "ultrasound", "ct_scan", "mri", "ecg", "echo_2d", "rehabilitation", "other",
  ]);
  const allowedOptions = new Set(["immediate", "after_physician_review", "scheduled"]);
  const markers = new Set<string>();
  const fileNames = new Set<string>();
  for (const doc of docs) {
    assert.ok(allowedCategories.has(doc.panel.category), `${doc.panel.category} is outside CK_results_category`);
    assert.ok(allowedOptions.has(doc.releaseOption), doc.releaseOption);
    assert.ok(["pending", "released", "archived"].includes(doc.status), doc.status);
    assert.ok(doc.originalFileName.length <= 255, "original_file_name is NVARCHAR(255)");
    assert.ok(doc.originalFileName.endsWith(".pdf"));
    assert.equal(markers.has(doc.marker), false, `duplicate marker ${doc.marker}`);
    markers.add(doc.marker);
    assert.equal(fileNames.has(doc.originalFileName), false, `duplicate file name ${doc.originalFileName}`);
    fileNames.add(doc.originalFileName);
  }
  assert.ok(docs.length >= scale.patients * scale.documentsPerPatient[0], "every patient gets documents");
  assert.ok(docs.some((doc) => doc.status === "pending"), "the results desk needs an unreleased row");
  assert.ok(docs.some((doc) => doc.status === "released"), "the patient portal needs unlockable rows");
  assert.ok(docs.some((doc) => doc.releaseOption === "scheduled"), "the scheduled state should appear");
});

test("the seed writes only values the portal constraints accept", () => {
  const source = read(SEED);
  assert.match(source, /doc\.status === "released" \? accessCodeHash : null/);
  assert.match(source, /bcrypt\.hash\(DEMO_ACCESS_CODE, 12\)/, "same cost the portal compares with");
  assert.match(source, /bcrypt\.hash\(DEMO_PASSWORD, 12\)/);
  assert.match(source, /"placeholder\.pdf"/, "a row is never readable as an extension-less key");
  assert.match(source, /finalRelativeName\(doc\.resultId, "pdf"\)/, "the same key helper the upload path uses");
  assert.match(source, /SET file_name = v\.file_name, file_size_bytes = v\.file_size_bytes/);
  assert.match(source, /status === "released" \? doc\.uploadedAt : null/, "only released rows carry date_released");
  assert.match(source, /flat\.length > 1800/, "batches stay under the driver parameter limit");
});

test("the generator is deterministic so screenshots repeat", () => {
  const source = read(SEED);
  assert.match(source, /function makeRandom\(seed: number\)/);
  assert.match(source, /random = makeRandom\(20261224 \+ scale\.patients\)/);
  assert.equal(/Math\.random/.test(source), false, "no Math.random in the fixture generator");
});

test("reference data is bootstrapped because a scripted database starts empty", () => {
  const source = read(SEED);
  assert.match(source, /seedPermissionsForDepartment\(code, \{ audit: true/);
  assert.match(source, /DEMO_DEPARTMENTS/);
  assert.match(source, /dbo\.departments/);
  for (const table of [
    "dbo.patient_physicians", "dbo.result_physicians", "dbo.result_reviews", "dbo.physician_patient_notes",
    "dbo.prescriptions", "dbo.prescription_items", "dbo.patient_departments", "dbo.notifications",
    "dbo.message_threads", "dbo.messages", "dbo.message_participants", "dbo.announcements",
    "dbo.patient_support_requests", "dbo.audit_logs", "dbo.hospital_doctors",
  ]) {
    assert.ok(source.includes(table), `${table} should be seeded`);
  }
  assert.match(source, /INSERT INTO dbo.users|MERGE dbo\.users/);
  assert.match(source, /MERGE dbo\.patients AS target/);
  assert.match(source, /MERGE dbo\.results AS target/);
  assert.match(source, /columnExists\("dbo\.hospital_doctors", "description"\)/, "035 may not be applied yet");
  assert.match(source, /columnExists\("dbo\.result_reviews", "patient_visible"\)/, "018 may not be applied yet");
});

test("cleanup is scoped by name pattern and deletes accounts last", () => {
  const source = read(CLEAR);
  assert.match(source, /WHERE username LIKE N'demo\.%'/, "users are matched by the demo prefix only");
  assert.match(source, /patient_his_id LIKE/, "patients are matched by the demo HIS prefix only");
  assert.match(source, /full_name IN \(/, "Our Doctors cards are removed by their exact seeded names");
  assert.ok(
    source.indexOf("DELETE FROM dbo.results") < source.indexOf("DELETE FROM dbo.users"),
    "results go before the accounts that own them",
  );
  assert.ok(
    source.indexOf("DELETE FROM dbo.patients") < source.indexOf("DELETE FROM dbo.users"),
    "the patient rows go before their portal users",
  );
  assert.match(source, /deleteStoredFile\(fileName\)/, "the PDFs are removed with the rows");
  assert.match(source, /Re-run with "--yes" to proceed/);
  assert.equal(/WHERE id (BETWEEN|>|<)/.test(source), false, "never sweep by id range");
});

test("the fixture PDFs render without a database", async () => {
  const seed = await import("./seed-demo.ts");
  const scale = seed.DEMO_SCALES.light;
  const patients = seed.buildPatientRows(scale).map((patient, index) => ({ ...patient, id: index + 1 }));
  const docs = seed.planDocuments(patients, scale);
  let total = 0;
  for (const doc of docs.slice(0, 6)) {
    const bytes = await seed.buildPdf(doc);
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-", "pdf-lib produced a PDF");
    assert.ok(bytes.length > 700, `${doc.originalFileName} is suspiciously small`);
    total += bytes.length;
  }
  assert.ok(total / 6 < 20_000, "demo PDFs stay small enough to generate hundreds of them");
});

test("both scripts are runnable by name", () => {
  const pkg = JSON.parse(read("scripts/package.json")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["seed-demo"], "tsx ./src/seed-demo.ts");
  assert.equal(pkg.scripts["clear-demo"], "tsx ./src/clear-demo.ts");
  for (const rel of [SEED, CLEAR]) {
    assert.ok(fs.existsSync(path.join(root, rel)), `${rel} must exist`);
    assert.match(read(rel), /process\.argv\.includes\("--yes"\)/, `${rel} requires --yes`);
  }
});
