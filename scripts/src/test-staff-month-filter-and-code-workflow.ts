/**
 * Staff month filter (Patients + Results) and the per-document access-code workflow
 * for "Forgot Access Code" requests. Source/unit tests only — no live DB.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  localDayEndIso,
  localDayStartIso,
  monthDateInputs,
  staffMonthRange,
} from "../../artifacts/ace-results-portal/src/lib/staff-month";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const OCT_2026 = new Date(2026, 9, 21, 17, 0, 0);

test("All months applies no date window", () => {
  assert.equal(staffMonthRange(null, OCT_2026), null);
  assert.deepEqual(monthDateInputs(null, OCT_2026), { from: "", to: "" });
});

test("current and past months resolve to this year; later months to last year", () => {
  assert.equal(staffMonthRange(9, OCT_2026)!.label, "October 2026");
  assert.equal(staffMonthRange(0, OCT_2026)!.label, "January 2026");
  assert.equal(staffMonthRange(11, OCT_2026)!.label, "December 2025");
  assert.equal(staffMonthRange(10, OCT_2026)!.label, "November 2025");
});

test("month window is [1st 00:00, next 1st 00:00) in local time", () => {
  const range = staffMonthRange(1, OCT_2026)!;
  assert.equal(range.start.getTime(), new Date(2026, 1, 1).getTime());
  assert.equal(range.end.getTime(), new Date(2026, 2, 1).getTime());
});

test("date inputs cover the whole month including the last day", () => {
  assert.deepEqual(monthDateInputs(1, OCT_2026), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(monthDateInputs(11, OCT_2026), { from: "2025-12-01", to: "2025-12-31" });
});

test("day bounds include the full local day (not UTC midnight)", () => {
  assert.equal(localDayStartIso("2026-10-31"), new Date(2026, 9, 31, 0, 0, 0, 0).toISOString());
  assert.equal(localDayEndIso("2026-10-31"), new Date(2026, 9, 31, 23, 59, 59, 999).toISOString());
  assert.ok(new Date(localDayEndIso("2026-10-31")) > new Date(localDayStartIso("2026-10-31")));
});

test("Patients API filters registration by created_at window in SQL (paginated, not client-side)", () => {
  const repo = read("lib/db/src/repos/patients.ts");
  assert.match(repo, /created_at >= @registeredFrom/);
  assert.match(repo, /created_at < @registeredTo/);
  assert.match(repo, /req\.input\("registeredFrom", sql\.DateTimeOffset/);
  const route = read("artifacts/api-server/src/routes/patients.ts");
  assert.match(route, /registeredFrom = parseOptionalDateQuery\(req\.query\.registeredFrom\)/);
  assert.match(route, /registeredFrom,\s*\n\s*registeredTo,/);
});

test("month dropdown only renders on pages that honor it", () => {
  const layout = read("artifacts/ace-results-portal/src/components/layout/staff-layout.tsx");
  assert.match(layout, /monthFilter \? \(\s*<MonthFilter/);
  assert.match(layout, /All months/);
  assert.match(read("artifacts/ace-results-portal/src/pages/patients/index.tsx"), /monthFilter=\{monthFilter\}/);
  assert.match(read("artifacts/ace-results-portal/src/pages/results/index.tsx"), /monthFilter=\{monthFilter\}/);
});

test("empty month shows a month-specific message on Patients and Results", () => {
  const patients = read("artifacts/ace-results-portal/src/pages/patients/index.tsx");
  assert.match(patients, /No patients registered in \$\{monthRange\.label\}/);
  assert.match(patients, /Show all months/);
  const results = read("artifacts/ace-results-portal/src/pages/results/index.tsx");
  assert.match(results, /No results uploaded in \$\{monthRange\.label\}/);
  assert.match(results, /Show all months/);
  assert.match(results, /dateTo: localDayEndIso\(dateTo\)/);
});

test("admin patient accounts no longer issue patient-level codes that cannot unlock documents", () => {
  const admin = read("artifacts/ace-results-portal/src/pages/admin/patients.tsx");
  assert.doesNotMatch(admin, /useRegenerateAccessCode/);
  assert.doesNotMatch(admin, /\/email-access-code/);
  assert.doesNotMatch(admin, /Issue & Email New Code/);
  // Stays in the admin portal: per-document codes are issued from an admin dialog.
  assert.match(admin, /<DocumentAccessCodesDialog/);
  assert.doesNotMatch(admin, /href=\{`\/patients\//);
});

test("per-document regenerate clears the patient's Forgot Access Code request", () => {
  const route = read("artifacts/api-server/src/routes/results.ts");
  const start = route.indexOf('router.post("/results/:id/regenerate-access-code"');
  const end = route.indexOf('router.post("/results/:id/resend-access-code"');
  const handler = route.slice(start, end);
  const clearAt = handler.indexOf("clearAccessCodeRequestedAt(patient.id)");
  assert.ok(clearAt > 0, "regenerate must clear the request flag");
  // Only after a successful issue (the failure branch returns first).
  assert.ok(clearAt > handler.indexOf("if (!issued.ok)"));
});
