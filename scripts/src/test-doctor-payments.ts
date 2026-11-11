/**
 * Doctor Portal Payments — source-text and pure-function assertions only.
 * LiveDB_ACE is never contacted here; the SQL is checked by reading it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  DOCTOR_PAYMENT_STATUSES,
  MAX_PAGE_SIZE,
  parseDoctorPaymentStatus,
} from "../../lib/db/src/repos/physician-payments.ts";
import {
  defaultRange,
  formatPeso,
  searchTransactions,
  shiftDate,
  statusLabel,
} from "../../artifacts/ace-results-portal/src/lib/doctor-payments.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const paymentsRepo = read("lib/db/src/repos/physician-payments.ts");
const usersRepoSource = read("lib/db/src/repos/users.ts");
const paymentsRoute = read("artifacts/api-server/src/routes/physician-payments.ts");
const routesIndex = read("artifacts/api-server/src/routes/index.ts");
const usersRoute = read("artifacts/api-server/src/routes/users.ts");
const specSource = read("lib/api-spec/openapi.yaml");
const zodSource = read("lib/api-zod/src/generated/api.ts");
const schemaSource = read("lib/api-client-react/src/generated/api.schemas.ts");
const migration = read("docs/migration/sql/025_user_his_datacenter_id.sql");
const paymentsPage = read("artifacts/ace-results-portal/src/pages/physician/payments.tsx");
const paymentsLib = read("artifacts/ace-results-portal/src/lib/doctor-payments.ts");
const accountDialog = read("artifacts/ace-results-portal/src/components/admin/account-dialog.tsx");
const accountsManager = read("artifacts/ace-results-portal/src/components/admin/accounts-manager.tsx");

function section(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} is missing`);
  return source.slice(start);
}

function fragment(name: string): string {
  const match = paymentsRepo.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  assert.ok(match, `${name} template literal is missing`);
  return match[1]!;
}

/** Just the body of a template literal, so later code in the same file is not searched. */
function bodyOf(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} is missing`);
  const open = source.indexOf("`", start);
  const close = source.indexOf("`", open + 1);
  assert.notEqual(close, -1, `${marker} has no closing backtick`);
  return source.slice(open, close);
}

test("migration 025 writes only to the portal database and is manual", () => {
  assert.match(migration, /MANUAL EXECUTION ONLY/i);
  assert.match(migration, /USE \[ACE_ResultsPortal\]/);
  assert.match(migration, /IF DB_NAME\(\) <> N'ACE_ResultsPortal'/);
  assert.match(migration, /COL_LENGTH\(N'dbo\.users', N'his_datacenter_id'\) IS NULL/);
  assert.match(migration, /ALTER TABLE dbo\.users ADD his_datacenter_id INT NULL/);
  // Nothing is copied or cached from LiveDB_ACE, so the script must not touch it.
  assert.match(migration, /DO NOT execute against LiveDB_ACE/i);
  assert.doesNotMatch(migration, /INSERT INTO|UPDATE .*SET|vwVouchersPayable/i);
});

test("the link column is read and written without breaking an unmigrated database", () => {
  assert.match(usersRepoSource, /export async function hisDatacenterIdColumnExists/);
  assert.match(usersRepoSource, /COL_LENGTH\(N'dbo\.users', N'his_datacenter_id'\)/);
  assert.match(usersRepoSource, /export async function findHisDatacenterId\b/);
  assert.match(usersRepoSource, /export async function findHisDatacenterIdsByIds/);
  assert.match(usersRepoSource, /export async function setHisDatacenterId/);
  // Kept out of the shared column list so login and every user query work before 025 runs.
  const userColumns = bodyOf(usersRepoSource, "const USER_COLUMNS");
  assert.doesNotMatch(userColumns, /his_datacenter_id/);
});

test("HIS datacenter ids are normalized to a positive int before they are stored", () => {
  assert.match(usersRepoSource, /export function normalizeHisDatacenterId/);
  assert.match(usersRepoSource, /Number\.isInteger\(id\) \|\| id <= 0/);
});

test("the admin link is validated, physician-only and reported back", () => {
  assert.match(usersRoute, /async function hisDatacenterLinkProblem\(/);
  assert.match(usersRoute, /return \{ status: 503, error: HIS_DATACENTER_ID_SCHEMA_MSG \};/);
  assert.match(usersRoute, /025_user_his_datacenter_id\.sql/);
  assert.match(usersRoute, /Only doctor accounts can be linked to a hospital payroll record/);
  assert.equal(usersRoute.match(/parseHisDatacenterIdInput\(/g)?.length, 3);
  assert.equal(usersRoute.match(/await usersRepo\.setHisDatacenterId\(/g)?.length, 2);
  assert.match(usersRoute, /hisDatacenterId: hisDatacenterIds\.get\(user\.id\) \?\? null/);
  assert.match(
    usersRoute,
    /linksHisDatacenter \? hisDatacenter\.value : null/,
    "a role change away from physician must drop the payroll link",
  );
});

test("the payroll link is mirrored through every contract surface", () => {
  assert.match(schemaSource, /hisDatacenterId\?: number \| null;/);
  assert.equal(schemaSource.match(/hisDatacenterId\?: number \| null;/g)?.length, 3);
  assert.equal(zodSource.match(/"hisDatacenterId": zod\.number\(\)\.nullish\(\)/g)?.length, 7);
  for (const schema of ["User:", "UserInput:", "UserUpdate:"]) {
    assert.match(
      section(specSource, `    ${schema}`).slice(0, 1500),
      /hisDatacenterId:/,
      `${schema} must carry the payroll link`,
    );
  }
  assert.match(specSource, /        hisDatacenterId:/);
  assert.equal(specSource.match(/hisDatacenterId:/g)?.length, 3);
});

test("every statement sent to LiveDB_ACE is a guarded SELECT", () => {
  assert.match(
    paymentsRepo,
    /const FORBIDDEN_SQL = \/\\b\(DROP\|TRUNCATE\|DELETE\|ALTER\|UPDATE\|INSERT\|MERGE/,
  );
  assert.match(paymentsRepo, /function assertReadOnlySelect/);
  assert.match(paymentsRepo, /\^\\s\*SELECT\\b\/is\.test\(sqlText\)/);
  const guarded = paymentsRepo.match(/assertReadOnlySelect\((\w+)\)/g) ?? [];
  assert.ok(guarded.length >= 5, `each statement must be guarded, found ${guarded.length}`);
  // The column probe is itself read-only, so probing the view cannot write.
  assert.match(paymentsRepo, /INFORMATION_SCHEMA\.COLUMNS/);
  assert.doesNotMatch(paymentsRepo, /\b(INSERT INTO|DELETE FROM|UPDATE \w+ SET|MERGE INTO)\b/);
  assert.doesNotMatch(paymentsRepo, /ACE_ResultsPortal/);
  assert.doesNotMatch(paymentsRepo, /\bJOIN\b/i, "the two databases are never joined");
});

test("the voucher filter is exactly the supplied WHERE clause", () => {
  const body = section(paymentsRepo, "function baseWhere()");
  assert.match(body, /FK_psDatacenter = @DoctorDatacenterID/);
  assert.match(body, /UPPER\(LTRIM\(RTRIM\(description\)\)\) = @Description/);
  assert.match(body, /docdate >= @StartDate/);
  assert.match(body, /docdate < DATEADD\(DAY, 1, @EndDate\)/);
  assert.match(body, /ISNULL\(postflag, 0\) = 1/);
  assert.match(body, /ISNULL\(cancelflag, 0\) = 0/);
  assert.match(body, /ISNULL\(deleteflag, 0\) = 0/);
  assert.match(paymentsRepo, /const DOCTORS_DESCRIPTION = "DOCTORS";/);
  assert.match(paymentsRepo, /\.input\("EndDate", sql\.Date, input\.toDate\)/);
});

test("amounts are summed in SQL, never recomputed in JavaScript", () => {
  const summary = section(paymentsRepo, "export async function summarizeDoctorPayments");
  assert.match(summary, /COALESCE\(SUM\(amount\), 0\) AS totalProfessionalFees/);
  assert.match(summary, /COALESCE\(SUM\(discamount\), 0\) AS totalDiscounts/);
  assert.match(summary, /COALESCE\(SUM\(ewtamount\), 0\) AS totalEwt/);
  assert.match(
    summary,
    /COALESCE\(SUM\(discamount\), 0\) \+ COALESCE\(SUM\(ewtamount\), 0\) AS totalDeductions/,
  );
  assert.match(summary, /COALESCE\(SUM\(netamount\), 0\) AS totalNetPayable/);
  assert.match(summary, /COALESCE\(SUM\(balance\), 0\) AS outstandingBalance/);
  assert.match(summary, /COUNT\(\*\) AS totalVouchers/);

  const applied = fragment("APPLIED_AMOUNT_SQL");
  assert.match(applied, /WHEN netamount IS NULL OR balance IS NULL THEN 0/);
  assert.match(applied, /WHEN netamount - balance < 0 THEN 0/);
  assert.match(applied, /ELSE netamount - balance/);
  assert.match(summary, /COALESCE\(SUM\(\$\{APPLIED_AMOUNT_SQL\}\), 0\) AS totalAppliedAmount/);

  // No arithmetic on amounts in the repo or the route beyond the SQL strings.
  assert.doesNotMatch(paymentsRepo, /\.reduce\(/);
  assert.doesNotMatch(paymentsRoute, /transactions\.reduce|summary\.\w+ \+/);
});

test("status labels and status filters select the same rows", () => {
  const statusSql = fragment("PAYMENT_STATUS_SQL");
  assert.match(statusSql, /WHEN ISNULL\(balance, 0\) <= 0 THEN 'PAID'/);
  assert.match(statusSql, /WHEN balance < netamount THEN 'PARTIALLY PAID'/);
  assert.match(statusSql, /ELSE 'UNPAID'/);

  const predicates = section(paymentsRepo, "const STATUS_PREDICATES");
  assert.match(predicates, /PAID: "ISNULL\(balance, 0\) <= 0"/);
  assert.match(
    predicates,
    /"PARTIALLY PAID": "ISNULL\(balance, 0\) > 0 AND balance < netamount"/,
  );
  assert.match(
    predicates,
    /UNPAID: "ISNULL\(balance, 0\) > 0 AND \(netamount IS NULL OR balance >= netamount\)"/,
  );
  // The filter is appended to the same WHERE the summary and monthly rows use.
  assert.equal(paymentsRepo.match(/baseWhere\(\)\}\\n\$\{statusWhere/g)?.length, 3);
});

test("monthly groups are by voucher date, not by any disbursement date", () => {
  const monthly = section(paymentsRepo, "export async function monthlyDoctorPayments");
  assert.match(monthly, /YEAR\(docdate\) AS paymentYear/);
  assert.match(monthly, /MONTH\(docdate\) AS paymentMonth/);
  assert.match(monthly, /DATENAME\(MONTH, docdate\) AS monthName/);
  assert.match(monthly, /GROUP BY\s+YEAR\(docdate\),\s+MONTH\(docdate\),\s+DATENAME\(MONTH, docdate\)/);
  assert.match(monthly, /ORDER BY paymentYear, paymentMonth/);
  assert.doesNotMatch(monthly, /settlementdate|disbursementdate|checkdate/i);
});

test("paging is bounded and ordered over the filtered set", () => {
  const list = section(paymentsRepo, "export async function listDoctorPaymentVouchers");
  assert.match(list, /ORDER BY docdate DESC, \$\{order\} DESC/);
  assert.match(list, /OFFSET \$\{offset\} ROWS FETCH NEXT \$\{limit\} ROWS ONLY/);
  assert.match(list, /limit < 1 \|\| limit > MAX_PAGE_SIZE/);
  assert.match(list, /SELECT COUNT\(\*\) AS total/);
  assert.equal(MAX_PAGE_SIZE, 5000);
  // The sequence column is probed before use because the view's own name may differ.
  assert.match(list, /await orderColumn\(\)/);
  assert.match(paymentsRepo, /if \(names\.has\("docno"\)\) return "docno";/);
});

test("the endpoint can only ever answer for the signed-in doctor", () => {
  assert.match(routesIndex, /import physicianPaymentsRouter from "\.\/physician-payments"/);
  assert.match(routesIndex, /router\.use\(physicianPaymentsRouter\)/);
  assert.match(
    paymentsRoute,
    /router\.get\(\s*"\/physician\/payments",\s*requireAuth,\s*requireRole\("physician"\)/,
  );
  assert.match(paymentsRoute, /usersRepo\.findHisDatacenterId\(req\.user!\.userId\)/);
  assert.doesNotMatch(
    paymentsRoute,
    /req\.(query|body|params)\.(datacenterId|doctorId|fk|his)/i,
    "a caller must never be able to name another doctor",
  );
  // An unlinked account is answered before any LiveDB_ACE query runs.
  const handler = section(paymentsRoute, '"/physician/payments"');
  const unmappedAt = handler.indexOf('status: "unmapped"');
  const queryAt = handler.indexOf("listDoctorPaymentVouchers");
  assert.ok(unmappedAt > 0 && queryAt > unmappedAt);
  assert.match(paymentsRoute, /status: "unconfigured", error: HIS_LINK_SCHEMA_MSG/);
});

test("the list and the detail route share one filter path and a bounded csv stream", () => {
  assert.match(paymentsRoute, /parseDoctorPaymentStatus\(req\.query\.status\)/);
  assert.match(paymentsRoute, /limit: physicianPaymentsRepo\.MAX_PAGE_SIZE/);
  assert.match(paymentsRoute, /text\/csv; charset=utf-8/);
  assert.match(paymentsRoute, /attachment; filename="professional-fees-\$\{range\.from\}-to-\$\{range\.to\}\.csv"/);
  assert.match(paymentsRoute, /Cache-Control", "private, no-store/);
  // The voucher detail stays scoped to the caller's own payroll identity.
  const detail = section(paymentsRepo, "export async function findDoctorPaymentVoucher");
  assert.match(detail, /SELECT TOP \(1\)/);
  assert.match(detail, /FK_psDatacenter = @DoctorDatacenterID/);
  assert.match(detail, /PK_TRXNO = @TransactionID/);
});

test("openapi documents both payment endpoints", () => {
  assert.match(specSource, /  \/physician\/payments:/);
  assert.match(specSource, /  \/physician\/payments\/\{transactionId\}:/);
  assert.match(specSource, /operationId: listPhysicianPayments/);
  assert.match(specSource, /operationId: getPhysicianPaymentVoucher/);
  assert.match(specSource, /enum: \[ALL, PAID, "PARTIALLY PAID", UNPAID\]/);
  assert.match(specSource, /DoctorPaymentTransaction:/);
  assert.match(specSource, /DoctorPaymentSummary:/);
  assert.match(specSource, /DoctorPaymentMonth:/);
  assert.match(specSource, /LiveDB_ACE FK_psDatacenter/);
});

test("status parsing accepts the wire forms the portal sends", () => {
  assert.equal(parseDoctorPaymentStatus("PARTIALLY_PAID"), "PARTIALLY PAID");
  assert.equal(parseDoctorPaymentStatus("paid"), "PAID");
  assert.equal(parseDoctorPaymentStatus("ALL"), null);
  assert.equal(parseDoctorPaymentStatus(""), null);
  assert.equal(parseDoctorPaymentStatus("BOGUS"), null);
  assert.deepEqual(DOCTOR_PAYMENT_STATUSES, ["PAID", "PARTIALLY PAID", "UNPAID"]);
});

test("invalid ranges and ids are rejected before any query", () => {
  assert.match(paymentsRoute, /from and to must be YYYY-MM-DD dates/);
  assert.match(paymentsRoute, /to must not be before from/);
  assert.match(paymentsRoute, /transactionId must be a positive number/);
  const valid = section(paymentsRepo, "function validQuery");
  assert.match(valid, /Number\.isInteger\(input\.datacenterId\)/);
  assert.match(valid, /input\.fromDate <= input\.toDate/);
});

test("the payments page renders server figures only", () => {
  assert.match(paymentsLib, /customFetch<\{[\s\S]*\}>\(`\/api\/physician\/payments\?\$\{query\(filters\)\}`/);
  assert.match(paymentsLib, /export async function downloadPaymentsCsv/);
  assert.match(paymentsLib, /export async function exportPaymentsPdf/);
  assert.match(paymentsPage, /queryKey: \["doctor-payments", from, to, status, page, pageSize\]/);
  assert.match(paymentsPage, /fetchDoctorPayments\(filters\)/);
  assert.match(paymentsPage, /formatPeso\(summary\.totalProfessionalFees\)/);
  assert.doesNotMatch(paymentsPage, /2_480_000|248_000|2_232_000|1_920_000|312_000/);
  assert.doesNotMatch(paymentsPage, /Payments are not available yet/);
  assert.match(paymentsPage, /title="No payroll record is linked to this account\."/,
    "an unmapped account sees no figures");
});

test("amounts are formatted as peso without being altered", () => {
  assert.equal(formatPeso(2480000), "₱2,480,000.00");
  assert.equal(formatPeso(0), "₱0.00");
  assert.equal(statusLabel("PARTIALLY PAID"), "Partially Paid");
});

test("search filters the loaded page and never re-adds totals", () => {
  const rows = [
    { voucherNo: "PV-20", remarks: "Nov 1-15 consult", paymentStatus: "PAID", voucherDate: "2026-11-05" },
    { voucherNo: "PV-21", remarks: "Locum", paymentStatus: "UNPAID", voucherDate: "2026-10-01" },
  ] as never;
  assert.deepEqual(searchTransactions(rows, "pv-21").map((row) => row.voucherNo), ["PV-21"]);
  assert.deepEqual(searchTransactions(rows, "  ").map((row) => row.voucherNo), ["PV-20", "PV-21"]);
  assert.equal(searchTransactions(rows, "nothing matches").length, 0);
});

test("the default window is the current hospital year through today", () => {
  const range = defaultRange(new Date(2026, 10, 10));
  assert.equal(range.from, "2026-01-01");
  assert.equal(range.to, "2026-11-10");
  assert.equal(shiftDate("2026-11-10", -1), "2026-11-09");
  assert.equal(shiftDate("2026-01-01", -1), "2025-12-31");
});

test("the HIS datacenter id is entered where the ShanScheduler link is entered", () => {
  assert.match(accountDialog, /hisDatacenterId: ""/);
  assert.match(accountDialog, /HIS Datacenter ID \(FK_psDatacenter\)/);
  assert.match(accountDialog, /update\("hisDatacenterId", value\.replace\(\/\[\^\\d\]\/g, ""\)\)/);
  assert.match(accountsManager, /hisDatacenterId: account\.hisDatacenterId == null \? "" : String\(account\.hisDatacenterId\)/);
  assert.match(accountsManager, /kind === "doctor" \? \{ hisDatacenterId: hisId\.value \} : \{\}/);
  assert.match(accountsManager, /function parseDoctorHisId\(/);
});

test("the exported PDF keeps every amount inside its own column", () => {
  assert.match(
    paymentsLib,
    /rightAligned \? columnEdges\[index \+ 1\] - 4 : columnEdges\[index\] \+ 4/,
    "a right-aligned cell is anchored to the right edge of its column",
  );
  assert.doesNotMatch(
    paymentsLib,
    /x \+= column\.width/,
    "no running left-edge cursor may anchor an amount, or it overlaps the column to its left",
  );
  assert.match(paymentsLib, /drawColumnText\(index, cellValue\(row, column\.key\), y\)/);
});

test("the By month list scrolls inside its own region", () => {
  assert.match(
    paymentsPage,
    /flex min-h-0 flex-shrink-0 flex-col overflow-hidden[\s\S]{0,400}>By month<[\s\S]{0,220}doc-scroll min-h-0 flex-1 overflow-y-auto/,
    "the month list needs a bounded flex parent and its own overflow-y-auto",
  );
});

test("the LiveDB_ACE search sits above the fields it prefills", () => {
  const picker = accountDialog.indexOf("<HisDoctorPicker");
  const firstName = accountDialog.indexOf('label="First name"');
  assert.ok(picker > -1 && firstName > -1, "both the picker and the name fields exist");
  assert.ok(picker < firstName, "the search is the first thing the doctor form shows");
  assert.equal(accountDialog.match(/<HisDoctorPicker/g)?.length, 1, "rendered exactly once");
});

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(full);
    return entry.name.endsWith(".tsx") ? [full] : [];
  });
}

test("no ui primitive uses the Tailwind v3 custom-property shorthand", () => {
  const uiDir = path.join(repoRoot, "artifacts/ace-results-portal/src/components/ui");
  const offenders = tsxFiles(uiDir).filter((file) => {
    const source = fs.readFileSync(file, "utf8");
    return /(?:^|[\s"'`])(?:[a-z-]+)?-\[--[a-z]/.test(source);
  });
  assert.deepEqual(
    offenders.map((file) => path.relative(repoRoot, file)),
    [],
    "on Tailwind v4, w-[--cell-size] compiles to the invalid width:--cell-size and the browser drops it; use w-(--cell-size)",
  );
});

test("no page or feature component ships a native dropdown or date picker", () => {
  const srcRoot = path.join(repoRoot, "artifacts/ace-results-portal/src");
  const scanned = [...tsxFiles(path.join(srcRoot, "pages")), ...tsxFiles(path.join(srcRoot, "components"))].filter(
    (file) => !file.includes(`${path.sep}ui${path.sep}`),
  );
  assert.ok(scanned.length > 40, "the sweep must cover the app, not an empty folder");
  const offenders = scanned.filter((file) => {
    const source = fs.readFileSync(file, "utf8");
    return /<select[\s>]/.test(source) || /<option[\s>]/.test(source) || /type="date"/.test(source);
  });
  assert.deepEqual(
    offenders.map((file) => path.relative(repoRoot, file)),
    [],
    "dropdowns go through OptionSelect and dates through DateField, so nothing shows the operating system's blue panel",
  );
});
