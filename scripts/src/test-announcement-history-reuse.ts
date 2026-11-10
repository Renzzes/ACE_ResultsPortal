/**
 * Reuse in the admin announcement history must update the announcement it came
 * from, and Remove must withdraw it — never leave the audience with duplicates.
 * Source-text assertions only; no database connection.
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

const route = read("artifacts/api-server/src/routes/announcements.ts");
const announcementsRepo = read("lib/db/src/repos/announcements.ts");
const notificationsRepo = read("lib/db/src/repos/notifications.ts");
const commsApi = read("artifacts/ace-results-portal/src/lib/comms-api.ts");
const page = read("artifacts/ace-results-portal/src/pages/admin/announcements.tsx");
const spec = read("lib/api-spec/openapi.yaml");

test("the history list covers drafts and published announcements", () => {
  assert.match(page, /queryKey: \["announcements-admin"\]/);
  assert.match(page, /fetchAnnouncements\(\{ includeDrafts: true, page: 1, limit: 50 \}\)/);
  assert.match(commsApi, /params\?: \{ includeDrafts\?: boolean; page\?: number; limit\?: number \}/);
  assert.match(page, /History/);
});

test("reuse edits the stored row instead of inserting a second announcement", () => {
  const revise = between(route, 'router.post("/announcements/:id/revise"', "router.delete(\"/announcements/:id\"");
  assert.match(revise, /canManageAnnouncements\(req\.user!\.role\)/);
  assert.match(revise, /announcementsRepo\.reviseAnnouncement\(id, \{ title, body, priority, expiresAt \}, tx\)/);
  assert.doesNotMatch(revise, /insertAnnouncement\(/);
  assert.doesNotMatch(revise, /announcementsRepo\.deleteAnnouncement\(/);
  // Reuse is a client-side prefill plus one call: no recipient is ever supplied by the caller.
  assert.doesNotMatch(revise, /req\.body\.(recipient|recipientUserId)/);
  assert.match(revise, /announcement_revised id=\$\{row\.id\}/);
});

test("a revision is re-delivered once, after the previous copies are withdrawn", () => {
  const revise = between(route, 'router.post("/announcements/:id/revise"', "router.delete(\"/announcements/:id\"");
  assert.ok(
    revise.indexOf("deleteByEntity(") < revise.indexOf("insertNotificationsDeduped("),
    "the old notifications must be withdrawn before the new ones are issued",
  );
  assert.match(revise, /deleteByEntity\("announcement", "announcement", id, tx\)/);
  // Drafts have no audience yet, so only a published row is re-broadcast.
  assert.match(revise, /if \(row\.isPublished\) \{/);
  assert.match(revise, /resolveAudienceUserIds\(targets\)/);
});

test("the revise statement drops the draft-only guard and keeps published state", () => {
  const sql = between(announcementsRepo, "export async function reviseAnnouncement", "export async function deleteAnnouncement");
  assert.match(sql, /UPDATE dbo\.announcements/);
  assert.match(sql, /WHERE id = @id/);
  assert.doesNotMatch(sql, /is_published = 0/);
  assert.match(sql, /published_at = CASE WHEN is_published = 1 THEN SYSDATETIMEOFFSET\(\) ELSE published_at END/);
  // Every value is bound; nothing is interpolated into the statement.
  assert.doesNotMatch(sql, /\$\{/);
  assert.match(sql, /\.input\("id", sql\.Int, id\)/);
});

test("remove withdraws the announcement and the notices already sent", () => {
  const del = between(route, 'router.delete("/announcements/:id"', "router.post(\"/announcements/:id/publish\"");
  assert.match(del, /canManageAnnouncements\(req\.user!\.role\)/);
  assert.ok(
    del.indexOf("deleteByEntity(") < del.indexOf("deleteAnnouncement("),
    "notifications are withdrawn first so nothing is left pointing at a deleted row",
  );
  assert.match(del, /action: "delete"/);
  assert.match(del, /announcement_deleted id=\$\{id\}/);
  const repoDelete = between(announcementsRepo, "export async function deleteAnnouncement", "export async function publishAnnouncement");
  assert.match(repoDelete, /DELETE FROM dbo\.announcements OUTPUT DELETED\.id WHERE id = @id/);
  const repoNotifications = between(notificationsRepo, "export async function deleteByEntity", "export async function listNotificationsForUser");
  assert.match(repoNotifications, /WHERE type = @type AND entity_type = @entityType AND entity_id = @entityId/);
  assert.doesNotMatch(repoNotifications, /\$\{/);
});

test("the form chooses the endpoint from edit mode and never deletes without a confirmation", () => {
  assert.match(page, /const \[editingId, setEditingId\] = useState<number \| null>\(null\)/);
  assert.match(
    page,
    /if \(editingId === null\) createMut\.mutate\(draft\);\s*\r?\n\s*else reviseMut\.mutate\(draft\);/,
  );
  assert.match(page, /mutationFn: \(draft: Draft\) => reviseAnnouncement\(editingId as number, draft\)/);
  assert.match(page, /\{editingId === null \? "Save draft" : "Update announcement"\}/);
  // Reuse only fills the form.
  const reuse = between(page, "const reuse = (item: Announcement)", "const submit = () =>");
  assert.doesNotMatch(reuse, /\.mutate\(/);
  // Remove asks first: the button opens the dialog, the action mutates.
  assert.match(page, /onClick=\{\(\) => setRemoveTarget\(item\)\}/);
  assert.match(page, /<AlertDialog open=\{removeTarget !== null\}/);
  assert.equal(page.match(/removeMut\.mutate\(/g)?.length, 1);
  assert.match(page, /onClick=\{\(\) => removeTarget && removeMut\.mutate\(removeTarget\.id\)\}/);
});

test("revise and remove are documented", () => {
  assert.match(spec, /  \/announcements\/\{id\}\/revise:/);
  assert.match(spec, /operationId: reviseAnnouncement/);
  assert.match(spec, /operationId: deleteAnnouncement/);
  assert.match(commsApi, /`\/api\/announcements\/\$\{id\}\/revise`/);
  assert.match(commsApi, /method: "DELETE"/);
});
