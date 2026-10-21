/**
 * Issue C: Staff Desk archive must honor Admin RBAC key `archive`.
 * Isolated unit tests — no live DB, no real archives.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  roleHasPermission,
  setRolePermissionsCacheForTests,
  type RolePermissionKey,
} from "@workspace/db";
import {
  canArchiveResult,
  canListArchive,
  canMutateResultMetadata,
  canReleaseResult,
  canRestoreArchive,
  canUploadResults,
} from "../../artifacts/api-server/src/lib/rbac";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function perms(overrides: Partial<Record<RolePermissionKey, boolean>> = {}): Record<RolePermissionKey, boolean> {
  return {
    users: false,
    patients: true,
    results: true,
    upload_results: true,
    audit: false,
    archive: false,
    settings: false,
    ...overrides,
  };
}

test.afterEach(() => {
  setRolePermissionsCacheForTests(null);
});

test("archive=false results=true → canArchiveResult false; release still allowed", () => {
  setRolePermissionsCacheForTests({
    laboratory: perms({ results: true, archive: false }),
  });
  assert.equal(roleHasPermission("laboratory", "results"), true);
  assert.equal(roleHasPermission("laboratory", "archive"), false);
  assert.equal(canArchiveResult("laboratory"), false);
  assert.equal(canReleaseResult("laboratory"), true);
  assert.equal(canMutateResultMetadata("laboratory"), true);
  assert.equal(canListArchive("laboratory"), false);
  assert.equal(canRestoreArchive("laboratory"), false);
});

test("archive=true with results → canArchiveResult true", () => {
  setRolePermissionsCacheForTests({
    laboratory: perms({ results: true, archive: true }),
  });
  assert.equal(canArchiveResult("laboratory"), true);
  assert.equal(canListArchive("laboratory"), true);
  assert.equal(canRestoreArchive("laboratory"), true);
});

test("archive=true results=false → canArchiveResult true; release denied", () => {
  setRolePermissionsCacheForTests({
    laboratory: perms({ results: false, archive: true }),
  });
  assert.equal(canArchiveResult("laboratory"), true);
  assert.equal(canReleaseResult("laboratory"), false);
});

test("missing / unknown role → archive denied (fail closed to dept default archive=false)", () => {
  setRolePermissionsCacheForTests({
    laboratory: perms({ archive: true }),
  });
  assert.equal(canArchiveResult("unknown_dept_role"), false);
  assert.equal(canArchiveResult(""), false);
});

test("physician never archives even if cache wrongly grants archive", () => {
  setRolePermissionsCacheForTests({
    physician: perms({ archive: true, results: true }),
  });
  assert.equal(canArchiveResult("physician"), false);
});

test("upload/release gates unchanged relative to archive flag", () => {
  setRolePermissionsCacheForTests({
    radiology: perms({ archive: false, upload_results: true, results: true }),
  });
  assert.equal(canUploadResults("radiology"), true);
  assert.equal(canReleaseResult("radiology"), true);
  assert.equal(canArchiveResult("radiology"), false);
});

test("PATCH archive route still gates on canArchiveResult (source contract)", () => {
  const route = fs.readFileSync(
    path.join(repoRoot, "artifacts/api-server/src/routes/results.ts"),
    "utf8",
  );
  assert.match(route, /nextStatus === ["']archived["']/);
  assert.match(route, /canArchiveResult\(req\.user!\.role\)/);
});

test("frontend canArchiveResultsUi prefers permissions.archive and fails closed", () => {
  const src = fs.readFileSync(
    path.join(repoRoot, "artifacts/ace-results-portal/src/lib/staff-permissions.ts"),
    "utf8",
  );
  assert.match(src, /function canArchiveResultsUi/);
  assert.match(src, /permissions\.archive/);
  assert.match(src, /Fail closed/);
  assert.doesNotMatch(
    src,
    /export function canArchiveResultsUi\(\s*role:[^)]*\)\s*\{\s*return canUploadResultsUi/,
  );

  const resultsIndex = fs.readFileSync(
    path.join(repoRoot, "artifacts/ace-results-portal/src/pages/results/index.tsx"),
    "utf8",
  );
  assert.match(resultsIndex, /canArchiveResultsUi\(role,\s*auth\.user\?\.permissions\)/);

  const resultsDetail = fs.readFileSync(
    path.join(repoRoot, "artifacts/ace-results-portal/src/pages/results/detail.tsx"),
    "utf8",
  );
  assert.match(resultsDetail, /canArchiveResultsUi\(role,\s*auth\.user\?\.permissions\)/);

  const patientDetail = fs.readFileSync(
    path.join(repoRoot, "artifacts/ace-results-portal/src/pages/patients/detail.tsx"),
    "utf8",
  );
  assert.match(patientDetail, /canArchiveResultsUi\(role,\s*auth\.user\?\.permissions\)/);
});

test("formatUser exposes permissions.archive from roleHasPermission", () => {
  const fmt = fs.readFileSync(
    path.join(repoRoot, "artifacts/api-server/src/lib/formatters.ts"),
    "utf8",
  );
  assert.match(fmt, /archive:/);
  assert.match(fmt, /roleHasPermission\(u\.role, "archive"\)/);
});
