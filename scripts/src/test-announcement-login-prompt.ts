/**
 * The announcement prompt that appears after sign-in for every role.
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

function section(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} is missing`);
  return source.slice(start);
}

const announcementsRepoSource = read("lib/db/src/repos/announcements.ts");
const announcementsRoute = read("artifacts/api-server/src/routes/announcements.ts");
const portalRoute = read("artifacts/api-server/src/routes/portal.ts");
const commsApi = read("artifacts/ace-results-portal/src/lib/comms-api.ts");
const prompt = read("artifacts/ace-results-portal/src/components/comms/announcement-prompt.tsx");
const appSource = read("artifacts/ace-results-portal/src/App.tsx");
const specSource = read("lib/api-spec/openapi.yaml");

function handlerSource(source: string, marker: string, nextMarker: string): string {
  const start = section(source, marker);
  const end = start.indexOf(nextMarker, 1);
  assert.notEqual(end, -1, `${nextMarker} is missing after ${marker}`);
  return start.slice(0, end);
}

test("the pending query reads only this recipient's unread, live announcements", () => {
  const body = handlerSource(
    announcementsRepoSource,
    "export async function listPendingAnnouncements",
    "export async function findAnnouncementById",
  );
  assert.match(body, /SELECT TOP \(10\)/);
  assert.match(body, /FROM dbo\.notifications n/);
  assert.match(body, /INNER JOIN dbo\.announcements a ON a\.id = n\.entity_id/);
  assert.match(body, /WHERE n\.recipient_user_id = @recipientUserId/);
  assert.match(body, /n\.type = N'announcement'/);
  assert.match(body, /n\.entity_type = N'announcement'/);
  assert.match(body, /n\.is_read = 0/);
  assert.match(body, /a\.is_published = 1/);
  assert.match(body, /\(a\.expires_at IS NULL OR a\.expires_at > SYSDATETIMEOFFSET\(\)\)/);
  assert.match(body, /\.input\("recipientUserId", sql\.Int, recipientUserId\)/);
  assert.doesNotMatch(body, /\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|EXEC|EXECUTE)\b/);
  // Nothing is interpolated into the SQL: the only variable is the bound recipient.
  assert.doesNotMatch(body, /\$\{/);
});

test("the staff endpoint takes the recipient from the session, never the request", () => {
  const handler = handlerSource(announcementsRoute, '"/announcements/pending"', 'router.post("/announcements"');
  assert.match(handler, /requireAuth/);
  assert.match(handler, /listPendingAnnouncements\(req\.user!\.userId\)/);
  assert.doesNotMatch(handler, /req\.query\.recipient|req\.body\.recipient|req\.params\./);
  // A database without the messaging schema gets an empty prompt, not an error page.
  assert.match(handler, /announcements: \[\]/);
});

test("the portal endpoint resolves the patient account server-side", () => {
  const handler = handlerSource(portalRoute, '"/portal/announcements/pending"', 'router.get("/portal/notifications"');
  assert.match(handler, /requirePortalAuth/);
  assert.match(handler, /resolvePortalNotificationRecipient\(/);
  assert.match(handler, /listPendingAnnouncements\(resolved\.recipientUserId\)/);
  assert.doesNotMatch(handler, /req\.query\.recipient|req\.body\.recipient|req\.params\./);
});

test("closing the prompt is the notification read flag, so it never returns", () => {
  assert.match(commsApi, /"\/api\/portal\/announcements\/pending"[\s\S]{0,40}"\/api\/announcements\/pending"/);
  assert.match(prompt, /markPortalNotificationRead\(item\.notificationId\)/);
  assert.match(prompt, /markNotificationRead\(item\.notificationId\)/);
  assert.match(prompt, /enabled: signedIn/);
  assert.match(prompt, /signedIn \? \(pendingQuery\.data\?\.announcements\[0\] \?\? null\) : null/);
  assert.match(prompt, /invalidateQueries/);
  assert.match(prompt, /NOTIFICATION_ROOTS/);
  assert.match(prompt, /whitespace-pre-line/);
  assert.doesNotMatch(prompt, /dangerouslySetInnerHTML/);
  // One mount for every role, outside the router so no shell has to repeat it.
  assert.equal(appSource.match(/<AnnouncementPrompt \/>/g)?.length, 1);
  assert.ok(appSource.indexOf("<AnnouncementPrompt />") > appSource.indexOf("</WouterRouter>"));
});

test("both pending-announcement routes are documented", () => {
  assert.match(specSource, /  \/announcements\/pending:/);
  assert.match(specSource, /operationId: listPendingAnnouncements/);
  assert.match(specSource, /  \/portal\/announcements\/pending:/);
  assert.match(specSource, /operationId: listPortalPendingAnnouncements/);
});
