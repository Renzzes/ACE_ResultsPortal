/**
 * Guard rails for the local demo tenant (seed-demo.ts / clear-demo.ts).
 * Source-contract tests plus the production refusal — no database connection is opened.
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

test("both demo scripts refuse to run under NODE_ENV=production", async () => {
  const seed = await import("./seed-demo.ts");
  assert.throws(
    () => seed.assertDemoSeedAllowed({ NODE_ENV: "production" }),
    /development-only/,
    "seed refuses production",
  );
  assert.doesNotThrow(() => seed.assertDemoSeedAllowed({ NODE_ENV: "development" }));

  const clear = read(CLEAR);
  assert.match(clear, /function assertDemoClearAllowed/);
  assert.match(clear, /if \(\(env\.NODE_ENV \?\? ""\)\.toLowerCase\(\) === "production"\)/);
  assert.match(clear, /assertDemoClearAllowed\(\);/);
});

test("every demo credential is namespaced so it cannot collide with a real account", async () => {
  const seed = await import("./seed-demo.ts");
  const accounts = Object.values(seed.DEMO_ACCOUNTS);
  assert.equal(accounts.length, 4, "patient, staff, doctor and admin");
  assert.deepEqual(
    new Set(accounts.map((account) => account.role)),
    new Set(["super_admin", "medical_records", "physician", "patient"]),
  );
  for (const account of accounts) {
    assert.ok(account.username.startsWith("demo."), `${account.username} must be namespaced`);
    assert.match(account.email, /@example\.com$/, "demo mail never routes to a real domain");
  }
  assert.equal(seed.DEMO_PATIENT_HIS_ID, "DEMO-PT-001");
  // /portal/verify rejects anything longer than 32 characters.
  assert.ok(seed.DEMO_ACCESS_CODE.length <= 32);
  assert.ok(seed.DEMO_PASSWORD.length >= 8, "staff logins keep the eight-character policy");
});

test("the demo scripts never reach for the read-only HIS database", () => {
  for (const rel of [SEED, CLEAR]) {
    const source = read(rel);
    assert.equal(
      /getHisPool|hisRequest|checkHisConnectivity|loadHospitalDatabaseName|isHospitalUnavailableError/.test(
        source,
      ),
      false,
      `${rel} must not open a HIS connection`,
    );
    assert.equal(/getSchedulerPool|schedulerRequest/.test(source), false, `${rel} must not open the scheduler`);
    assert.equal(/CREATE TABLE|ALTER TABLE|DROP TABLE/.test(source), false, "no runtime DDL");
  }
});

test("the seed writes only values the portal constraints accept", () => {
  const source = read(SEED);
  const categories = [...source.matchAll(/category: "([a-z_]+)"/g)].map((m) => m[1]!);
  const allowed = new Set([
    "laboratory",
    "radiology",
    "ultrasound",
    "ct_scan",
    "mri",
    "ecg",
    "echo_2d",
    "rehabilitation",
    "other",
  ]);
  assert.equal(categories.length, 8, "eight demo documents");
  for (const category of categories) assert.ok(allowed.has(category), `${category} is outside CK_results_category`);

  const options = [...source.matchAll(/releaseOption: "([a-z_]+)"/g)].map((m) => m[1]!);
  for (const option of options) {
    assert.ok(["immediate", "after_physician_review", "scheduled"].includes(option), option);
  }
  assert.equal([...source.matchAll(/status: "pending"/g)].length >= 1, true, "one unreleased document");

  // Every released document gets the bcrypt hash; the pending one must not be unlockable.
  assert.match(source, /accessCodeHash: spec\.status === "released" \? accessCodeHash : null/);
  assert.match(source, /bcrypt\.hash\(DEMO_ACCESS_CODE, 12\)/, "same cost the portal compares with");
  assert.match(source, /bcrypt\.hash\(DEMO_PASSWORD, 12\)/);
});

test("result files land where the app reads them", () => {
  const source = read(SEED);
  assert.match(source, /finalRelativeName\(id, "pdf"\)/, "the same key helper the upload path uses");
  assert.match(source, /ensureStorageReady\(\), \.\.\.fileName\.split\("\/"\)/);
  // A row is never left pointing at an extension-less name the storage validator would reject.
  assert.match(source, /N'placeholder\.pdf'/);
  assert.match(source, /SET file_name = @fileName, file_size_bytes = @bytes/);
});

test("cleanup is scoped to the demo tenant and deletes accounts last", () => {
  const source = read(CLEAR);
  assert.match(source, /WHERE username IN \(/, "users are matched by the demo usernames only");
  assert.match(source, /WHERE patient_his_id = @hisId/, "the patient is matched by the demo HIS id only");
  assert.ok(
    source.indexOf("DELETE FROM dbo.results") < source.indexOf("DELETE FROM dbo.users"),
    "results go before the accounts that own them",
  );
  assert.ok(
    source.indexOf("DELETE FROM dbo.patients") < source.indexOf("DELETE FROM dbo.users"),
    "the patient row goes before its portal user",
  );
  assert.match(source, /deleteStoredFile\(fileName\)/, "the PDFs are removed with the rows");
  assert.match(source, /Re-run with "--yes" to proceed/);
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
