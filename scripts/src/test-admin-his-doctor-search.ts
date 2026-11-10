/**
 * Admin LiveDB_ACE doctor search — source-text and pure-function assertions.
 * LiveDB_ACE is never contacted here; the SQL is checked by reading it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
    HOSPITAL_DOCTOR_SEARCH_LIMIT,
    normalizeHospitalDoctorQuery,
    splitHospitalFullName,
} from "../../lib/db/src/repos/his-doctors.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const directoryRepo = read("lib/db/src/repos/his-doctors.ts");
const paymentsRepo = read("lib/db/src/repos/physician-payments.ts");
const usersRepoSource = read("lib/db/src/repos/users.ts");
const adminRoute = read("artifacts/api-server/src/routes/admin.ts");
const dbIndex = read("lib/db/src/index.ts");
const openapi = read("lib/api-spec/openapi.yaml");
const picker = read("artifacts/ace-results-portal/src/components/admin/his-doctor-picker.tsx");
const accountDialog = read("artifacts/ace-results-portal/src/components/admin/account-dialog.tsx");
const adminApi = read("artifacts/ace-results-portal/src/lib/admin-api.ts");
const accountsManager = read("artifacts/ace-results-portal/src/components/admin/accounts-manager.tsx");

function body(name: string): string {
  const match = directoryRepo.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  assert.ok(match, `${name} template literal is missing`);
  return match[1]!;
}

test("the hospital name splitter follows the ledger convention", () => {
  assert.deepEqual(splitHospitalFullName("SALONGA, MCARTHUR CONRADO JR. ADOLFO"), {
    firstName: "MCARTHUR",
    lastName: "SALONGA",
  });
  assert.deepEqual(splitHospitalFullName("  ABAD   MARIA  CRISTINA "), {
    firstName: "",
    lastName: "ABAD MARIA CRISTINA",
  });
  assert.deepEqual(splitHospitalFullName("QUIAMBO, "), {
    firstName: "",
    lastName: "QUIAMBO",
  });
  assert.deepEqual(splitHospitalFullName("PUNZALAN, JOSEPH"), {
    firstName: "JOSEPH",
    lastName: "PUNZALAN",
  });
});

test("the search term is length-bounded and whitespace-collapsed", () => {
  assert.equal(normalizeHospitalDoctorQuery("  sa   longa "), "sa longa");
  assert.equal(normalizeHospitalDoctorQuery("a"), null);
  assert.equal(normalizeHospitalDoctorQuery("".repeat(61)), null);
  assert.equal(normalizeHospitalDoctorQuery(null), null);
  assert.equal(normalizeHospitalDoctorQuery(9938), null);
  assert.equal(HOSPITAL_DOCTOR_SEARCH_LIMIT, 50);
});

test("the directory reads LiveDB_ACE through the HIS pool only", () => {
  assert.ok(directoryRepo.includes('from "../his-pool"'), "must use his-pool");
  assert.equal(
    /from\s+"\.\.\/(pool|scheduler-pool)"/.test(directoryRepo),
    false,
    "must not use the portal or scheduler pool",
  );
  assert.ok(directoryRepo.includes("dbo.vwVouchersPayableMstrList"));
  assert.ok(directoryRepo.includes('const DOCTORS_DESCRIPTION = "DOCTORS"'));
});

test("both directory statements are guarded SELECT-only", () => {
  assert.ok(directoryRepo.includes("function assertReadOnlySelect"), "guard is missing");
  assert.ok(directoryRepo.includes("assertReadOnlySelect(select)"), "guard is not applied");
  for (const name of ["DIRECTORY_SELECT", "DIRECTORY_BY_ID_SELECT"]) {
    const sql = body(name);
    assert.match(sql, /^\s*SELECT\b/, `${name} must start with SELECT`);
    for (const verb of [
      "INSERT",
      "UPDATE",
      "DELETE",
      "DROP",
      "TRUNCATE",
      "ALTER",
      "MERGE",
      "EXEC",
      "sp_executesql",
    ]) {
      assert.equal(
        new RegExp(`\\b${verb}\\b`, "i").test(sql),
        false,
        `${name} contains ${verb}`,
      );
    }
    assert.ok(sql.includes("UPPER(LTRIM(RTRIM(p.description))) = @description"), name);
    assert.ok(sql.includes("p.FK_psDatacenter"), name);
    assert.ok(sql.includes("${LEDGER_FLAG_PREDICATE}"), `${name} must reuse the ledger flag filter`);
  }
  assert.ok(
    directoryRepo.includes('import { LEDGER_FLAG_PREDICATE } from "./physician-payments"'),
    "the flag filter must be shared with the Payments repo, not retyped",
  );
  assert.ok(paymentsRepo.includes("export const LEDGER_FLAG_PREDICATE"));
});

test("no hospital column is ever concatenated into the SQL", () => {
  const select = body("DIRECTORY_SELECT");
  assert.ok(select.includes("LIKE @pattern ESCAPE"), "name search must be parameterised");
  assert.ok(select.includes("TOP (@limit)"), "result size must be bound");
  assert.equal(select.includes("${term}"), false, "raw search term interpolated");
  assert.equal(/req\.input\([^)]*\$\{/.test(directoryRepo), false, "interpolated bind value");
});

test("the directory never reads a contact column", () => {
  for (const name of ["DIRECTORY_SELECT", "DIRECTORY_BY_ID_SELECT"]) {
    const sql = body(name).toLowerCase();
    for (const contact of ["email", "mobile", "phone", "telefax", "address", "picture"]) {
      assert.equal(sql.includes(contact), false, `${name} reads ${contact}`);
    }
  }
});

test("the repo is exported from the db package", () => {
  assert.ok(dbIndex.includes('export * as hisDoctorsRepo from "./repos/his-doctors"'));
  assert.ok(dbIndex.includes("HospitalDoctorSearchResult"));
});

test("GET /api/admin/his-doctors is super-admin only and never 500s on a HIS outage", () => {
  const start = adminRoute.indexOf('"/admin/his-doctors"');
  assert.notEqual(start, -1, "route is missing");
  const block = adminRoute.slice(start, start + 3200);
  assert.ok(block.includes('requireRole("super_admin")'));
  assert.ok(block.includes("hisDoctorsRepo.searchHospitalDoctors"));
  assert.ok(block.includes("hisDoctorsRepo.findHospitalDoctorByDatacenterId"));
  assert.ok(block.includes("usersRepo.findHisDatacenterOwners"));
  assert.ok(block.includes("LiveDB_ACE could not be reached"), "must explain the degraded state");
  assert.ok(block.includes("logger.warn"), "the real SQL reason must reach the service log");
});

test("the owner lookup is SELECT-only and scoped to physician accounts", () => {
  const start = usersRepoSource.indexOf("export async function findHisDatacenterOwners");
  assert.notEqual(start, -1, "findHisDatacenterOwners is missing");
  const block = usersRepoSource.slice(start, start + 1200);
  assert.ok(block.includes("WHERE role = 'physician' AND is_active = 1"));
  assert.ok(block.includes("his_datacenter_id IN (${list})"), "must bind every id");
  assert.match(block.slice(block.indexOf("FROM dbo.users"), block.indexOf("ORDER BY")), /^\s*FROM dbo\.users\s+WHERE/);
});

test("the endpoint is documented in OpenAPI", () => {
  assert.ok(openapi.includes("  /admin/his-doctors:"));
  assert.ok(openapi.includes("    HospitalDoctor:"));
  assert.ok(openapi.includes("operationId: listHospitalDoctors"));
});

test("the picker searches LiveDB_ACE and the dialog fills editable fields", () => {
  assert.ok(picker.includes("searchHospitalDoctors"));
  assert.ok(picker.includes("lookupHospitalDoctor"));
  assert.ok(picker.includes("ID_LOOKUP_MS"), "typing an ID must not fire a lookup per digit");
  assert.ok(picker.includes("onChange={(event) => setTerm(event.target.value)}"));
  assert.ok(picker.includes("Find this doctor in LiveDB_ACE"));

  const dialogStart = accountDialog.indexOf("<HisDoctorPicker");
  assert.notEqual(dialogStart, -1, "picker is not mounted in the dialog");
  const dialogBlock = accountDialog.slice(dialogStart, dialogStart + 900);
  assert.ok(dialogBlock.includes('update("hisDatacenterId", String(doctor.datacenterId))'));
  assert.ok(dialogBlock.includes('update("firstName", doctor.firstName)'));
  assert.ok(dialogBlock.includes('update("lastName", doctor.lastName)'));
  assert.ok(dialogBlock.includes('label="HIS Datacenter ID (FK_psDatacenter)"'));
  assert.equal(dialogBlock.includes("disabled"), false, "prefilled ID field must stay editable");
});

test("creating the account still writes only to the Portal database", () => {
  assert.ok(adminApi.includes("`/api/admin/his-doctors?"));
  assert.ok(accountsManager.includes("hisDatacenterId: hisId.value"));
  assert.equal(
    /INSERT INTO LiveDB|liveDb[A-Za-z]*\.dbo\.[A-Za-z]/.test(adminApi + picker),
    false,
    "the admin search must not name a hospital table outside the repo",
  );
  assert.equal(picker.includes("vwVouchersPayableMstrList"), false);
});
