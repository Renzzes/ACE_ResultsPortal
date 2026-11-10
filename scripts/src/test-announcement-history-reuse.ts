/**
 * The admin Announcement page keeps a history list, and every row can be reused
 * as the starting point for a new announcement. Source-text assertions only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `${start} is missing`);
  const slice = source.slice(from);
  const to = slice.indexOf(end, start.length);
  assert.notEqual(to, -1, `${end} is missing after ${start}`);
  return slice.slice(0, to);
}

const page = read("artifacts/ace-results-portal/src/pages/admin/announcements.tsx");
const commsApi = read("artifacts/ace-results-portal/src/lib/comms-api.ts");

test("the history list covers drafts and published announcements", () => {
  assert.match(page, /queryKey: \["announcements-admin"\]/);
  assert.match(page, /fetchAnnouncements\(\{ includeDrafts: true, page: 1, limit: 50 \}\)/);
  assert.match(commsApi, /params\?: \{ includeDrafts\?: boolean; page\?: number; limit\?: number \}/);
  assert.match(commsApi, /if \(params\?\.limit\) q\.set\("limit", String\(params\.limit\)\)/);
  assert.match(page, /History/);
});

test("reuse copies the stored announcement into the create form", () => {
  const reuse = between(page, "const reuse = (item: Announcement)", "const submit = () =>");
  assert.match(reuse, /setTitle\(item\.title\)/);
  assert.match(reuse, /setBody\(item\.body\)/);
  assert.match(reuse, /setPriority\(item\.priority\)/);
  assert.match(reuse, /setSelectedTargets\(targetKeysOf\(item\.targets\)\)/);
  assert.match(reuse, /setReusedFrom\(item\.id\)/);
  // Department audiences must come back as the same checkbox, not as a role.
  const mapper = between(page, "function targetKeysOf", "export default function");
  assert.match(mapper, /o\.targetType === t\.targetType/);
  assert.match(mapper, /o\.targetValue === t\.targetValue/);
});

test("reuse never publishes anything on its own", () => {
  const reuse = between(page, "const reuse = (item: Announcement)", "const submit = () =>");
  assert.doesNotMatch(reuse, /\.mutate\(/);
  assert.doesNotMatch(reuse, /fetch\(/);
  // Only the operator's Save draft click sends the create request.
  const submit = between(page, "const submit = () =>", "const items: Announcement\[\]");
  assert.match(submit, /createMut\.mutate\(\{ title: title\.trim\(\)/);
});

test("every history row offers Reuse, drafts and published alike", () => {
  const rows = between(page, "{items.map((item) =>", "</section>");
  assert.match(rows, /onClick=\{\(\) => reuse\(item\)\}/);
  assert.match(rows, /Reuse/);
  // Publish stays draft-only, so the Reuse button cannot be inside that guard.
  assert.match(rows, /!item\.isPublished \?\s*\(\s*<Button/);
});

test("the form says which announcement was reused and forgets it after saving", () => {
  assert.match(page, /\{reusedFrom !== null \?/);
  assert.match(page, /Reused from announcement #\{reusedFrom\}/);
  const onSuccess = between(page, "mutationFn: createAnnouncement", "const publishMut");
  assert.match(onSuccess, /setReusedFrom\(null\)/);
});
