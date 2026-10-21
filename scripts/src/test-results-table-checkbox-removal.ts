/**
 * Issue B: Staff Results table selection checkboxes removed.
 * Source-contract tests — no live DB, no archive/release/delete operations.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pagePath = "artifacts/ace-results-portal/src/pages/results/index.tsx";

function readPage(): string {
  return fs.readFileSync(path.join(root, pagePath), "utf8");
}

test("1–3. no selection checkboxes (desktop, mobile, or select-all)", () => {
  const page = readPage();
  assert.doesNotMatch(page, /selectedIds/);
  assert.doesNotMatch(page, /toggleAll/);
  assert.doesNotMatch(page, /toggleOne/);
  assert.doesNotMatch(page, /allPageSelected/);
  assert.doesNotMatch(page, /type=["']checkbox["']/);
  assert.doesNotMatch(page, /Select all results on this page/);
  assert.doesNotMatch(page, /aria-label=\{`Select \$\{/);
  assert.doesNotMatch(page, /\d+ selected/);
});

test("4. View still opens the result by id", () => {
  const page = readPage();
  assert.match(page, /const openResult = \(id: number\) => setLocation\(`\/results\/\$\{id\}`\)/);
  assert.match(page, /onClick=\{\(\) => openResult\(r\.id\)\}/);
  assert.match(page, />\s*View\s*</);
});

test("5. individual Actions menu remains permission-gated", () => {
  const page = readPage();
  assert.match(page, /DropdownMenu/);
  assert.match(page, /handleArchive\(r\.id\)/);
  assert.match(page, /handleRelease\(r\.id\)/);
  assert.match(page, /setDeleteId\(r\.id\)/);
  assert.match(page, /canArchive/);
  assert.match(page, /canRelease/);
  assert.match(page, /canDelete/);
  assert.match(page, /Open details/);
});

test("6. search, filters, pagination, and status display remain", () => {
  const page = readPage();
  assert.match(page, /patientSearch/);
  assert.match(page, /debouncedSearch/);
  assert.match(page, /setCategory/);
  assert.match(page, /setStatus/);
  assert.match(page, /dateFrom/);
  assert.match(page, /dateTo/);
  assert.match(page, /pageSize/);
  assert.match(page, /setPage/);
  assert.match(page, /Showing \{rangeStart\}/);
  assert.match(page, /STATUS_CLASSES/);
  assert.match(page, /r\.status/);
  assert.match(page, /useListResults/);
});

test("7. no unused selection state or helpers remain", () => {
  const page = readPage();
  assert.doesNotMatch(page, /setSelectedIds/);
  assert.doesNotMatch(page, /pageIds/);
  assert.doesNotMatch(page, /bg-\[hsl\(var\(--st-green-soft\)\)\]\/40/);
});

test("Actions handlers take a single result id (not a selection set)", () => {
  const page = readPage();
  assert.match(page, /const handleArchive = \(id: number\)/);
  assert.match(page, /const handleRelease = \(id: number\)/);
  assert.match(page, /archiveResult\.mutate\(\s*\{\s*id,/);
  assert.match(page, /releaseResult\.mutate\(\s*\{\s*id,/);
});
