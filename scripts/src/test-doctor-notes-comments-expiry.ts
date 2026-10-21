/**
 * Doctor notes (rich text, private), doctor comments shared to the Patient Portal,
 * admin result expiry, staff preview "Assigned to", and console-error fixes.
 * Synthetic data only — no live DB.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  noteHtmlToText,
  parseNoteBody,
  sanitizeNoteHtml,
  MAX_NOTE_HTML_LENGTH,
} from "../../artifacts/api-server/src/lib/note-html";
import {
  effectivePortalExpiry,
  isPortalExpiredAt,
  parsePortalExpiryRequest,
} from "../../artifacts/api-server/src/lib/result-portal-expiry";
import { buildResultCommentNotification } from "../../artifacts/api-server/src/lib/patient-result-comment";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

test("note sanitizer removes scripts, handlers, unsafe URLs and unsafe CSS", () => {
  const dirty = [
    `<p onclick="alert(1)">Hi <script>alert(2)</script><b>there</b></p>`,
    `<img src="x" onerror="alert(3)">`,
    `<a href="javascript:alert(4)">bad</a>`,
    `<a href="https://example.org/x" onmouseover="steal()">good</a>`,
    `<span style="color: red; background-image: url(https://evil); font-size: 14px">styled</span>`,
    `<iframe src="https://evil"></iframe><style>body{display:none}</style>`,
    `<svg><script>alert(5)</script></svg><!-- hidden --><form><input value="x"></form>`,
    `<div style="width: expression(alert(6))">x</div>`,
  ].join("");
  const clean = sanitizeNoteHtml(dirty);
  assert.doesNotMatch(clean, /script|onerror|onclick|onmouseover|javascript:|iframe|<style|svg|url\(|expression|<form|<input|hidden/i);
  assert.match(clean, /<p>Hi <b>there<\/b><\/p>/);
  assert.match(clean, /<a href="https:\/\/example\.org\/x" target="_blank" rel="noopener noreferrer nofollow">good<\/a>/);
  assert.match(clean, /<span style="color: red; font-size: 14px">styled<\/span>/);
  assert.match(clean, /<a>bad<\/a>/);
  assert.doesNotMatch(clean, /<img/);
});

test("note sanitizer keeps editor formatting and balances tags", () => {
  const html =
    `<div style="text-align: center">Title</div><ul><li><i>one</i></li><li>two</ul>` +
    `<table><tbody><tr><td colspan="2">cell</td></tr></tbody></table><hr><pre><code>a &lt; b</code></pre>` +
    `<img src="data:image/jpeg;base64,QUJD" alt="scan"><blockquote>indented</blockquote>&nbsp;x`;
  const clean = sanitizeNoteHtml(html);
  assert.match(clean, /<div style="text-align: center">Title<\/div>/);
  assert.match(clean, /<ul><li><i>one<\/i><\/li><li>two<\/li><\/ul>/);
  assert.match(clean, /<td colspan="2">cell<\/td>/);
  assert.match(clean, /<hr>/);
  assert.match(clean, /<pre><code>a &lt; b<\/code><\/pre>/);
  assert.match(clean, /<img src="data:image\/jpeg;base64,QUJD" alt="scan">/);
  assert.match(clean, /<blockquote>indented<\/blockquote>/);
  assert.equal(sanitizeNoteHtml("<b>open <i>nested"), "<b>open <i>nested</i></b>");
  assert.equal(sanitizeNoteHtml("a < b > c & d"), "a &lt; b &gt; c &amp; d");
  assert.equal(sanitizeNoteHtml(`<img src="data:image/svg+xml;base64,PHN2Zz4=">`), "");
});

test("note body parsing rejects empty and oversized notes", () => {
  assert.equal(parseNoteBody(undefined).ok, false);
  assert.equal(parseNoteBody("<p><br></p>").ok, false);
  assert.equal(parseNoteBody("<script>only</script>").ok, false);
  const big = parseNoteBody("x".repeat(MAX_NOTE_HTML_LENGTH + 1));
  assert.equal(big.ok, false);
  if (!big.ok) assert.match(big.error, /too large/);
  const ok = parseNoteBody("<p>BP 120/80</p><p>Follow up <b>2 weeks</b></p>");
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.text, "BP 120/80\nFollow up 2 weeks");
  assert.equal(noteHtmlToText("<div>a</div><div>b<br>c</div>"), "a\nb\nc");
});

test("doctor notes API is physician-only and scoped to the author", () => {
  const routes = read("artifacts/api-server/src/routes/physician.ts");
  for (const route of [
    `router.get(\n  "/physician/patients/:patientId/notes",\n  requireAuth,\n  requireRole("physician")`,
    `router.post(\n  "/physician/patients/:patientId/notes",\n  requireAuth,\n  requireRole("physician")`,
    `router.put(\n  "/physician/notes/:noteId",\n  requireAuth,\n  requireRole("physician")`,
    `router.delete(\n  "/physician/notes/:noteId",\n  requireAuth,\n  requireRole("physician")`,
  ]) {
    assert.ok(routes.replace(/\r\n/g, "\n").includes(route), `missing guarded route: ${route.split("\n")[1]}`);
  }
  assert.match(routes, /resolvePhysicianPatientAccess\(patientId, req\.user!\.userId\)\) === "none"/);
  assert.match(routes, /listNotesForPhysician\(patientId, req\.user!\.userId\)/);
  assert.match(routes, /findNoteForPhysician\(noteId, req\.user!\.userId\)/);
  assert.match(routes, /parseNoteBody\(/);
  const repo = read("lib/db/src/repos/physician-notes.ts");
  assert.match(repo, /WHERE patient_id = @patientId AND physician_id = @physicianId AND deleted_at IS NULL/);
  assert.match(repo, /WHERE id = @id AND physician_id = @physicianId AND deleted_at IS NULL/);
  assert.match(read("docs/migration/sql/021_physician_patient_notes.sql"), /CREATE TABLE dbo\.physician_patient_notes/);
});

test("Notes tab shows the private notes editor instead of prescription history", () => {
  const page = read("artifacts/ace-results-portal/src/pages/physician/patient-detail.tsx");
  assert.match(page, /<PhysicianPatientNotes patientId=\{patient\.id\} \/>/);
  assert.doesNotMatch(page, /PhysicianPatientPrescriptions/);
  const editor = read("artifacts/ace-results-portal/src/components/doctor/rich-text-editor.tsx");
  for (const label of [
    "Bold (Ctrl+B)", "Italic (Ctrl+I)", "Underline (Ctrl+U)", "Text color", "Highlight color", "Font size",
    "Align", "Bulleted list", "Increase indent", "Insert image", "Clear formatting", "Insert link",
    "Remove link", "Insert HTML", "Edit HTML", "Insert table", "Insert horizontal rule", "Insert code", "Plain text",
  ]) {
    assert.ok(editor.includes(label), `editor is missing "${label}"`);
  }
  assert.match(editor, /const DEFAULT_FONT_SIZE = 12;/);
  assert.match(editor, /sanitizeNoteHtml\(html\)/);
  const notes = read("artifacts/ace-results-portal/src/components/doctor/patient-notes.tsx");
  assert.match(notes, /Only you can see your notes/);
  assert.match(notes, /dangerouslySetInnerHTML=\{\{ __html: sanitizeNoteHtml\(note\.bodyHtml\) \}\}/);
});

test("doctor comments default to Share with patient and report delivery", () => {
  const dialog = read("artifacts/ace-results-portal/src/components/doctor/document-preview.tsx");
  assert.match(dialog, /useState\(true\)/);
  assert.match(dialog, /Share with patient/);
  assert.match(dialog, /JSON\.stringify\(\{ comment, shareWithPatient: sharing \}\)/);
  const route = read("artifacts/api-server/src/routes/results.ts");
  assert.match(route, /patientShareStatus/);
  assert.match(route, /previous\?\.patientVisible === true/);
  const publish = read("artifacts/api-server/src/lib/patient-result-comment.ts");
  assert.match(publish, /notification: buildResultCommentNotification\(/);
  assert.match(publish, /publishPersistedMessage\(/);
  const note = buildResultCommentNotification({ physicianName: "Dr. Synthetic, Ana", originalFileName: "cbc.pdf" });
  assert.equal(note.title, "Doctor's comment on your result");
  assert.match(note.body, /Dr\. Synthetic, Ana commented on cbc\.pdf/);
  const thread = read("artifacts/api-server/src/lib/direct-thread.ts");
  assert.equal((thread.match(/\.\.\.input\.notification,/g) ?? []).length, 2);
});

test("portal expiry: rule parsing and effective dates", () => {
  const now = new Date("2026-10-21T00:00:00Z");
  assert.equal(parsePortalExpiryRequest({}, now).ok, false);
  assert.equal(parsePortalExpiryRequest({ resultIds: [1], durationDays: 0 }, now).ok, false);
  assert.equal(parsePortalExpiryRequest({ resultIds: [1], durationDays: 30, expiresAt: "2027-01-01" }, now).ok, false);
  assert.equal(parsePortalExpiryRequest({ resultIds: [1], expiresAt: "2026-01-01" }, now).ok, false);
  const days = parsePortalExpiryRequest({ resultIds: [3, 3, "4", -1], durationDays: 30 }, now);
  assert.deepEqual(days.ok && days.target, { all: false, resultIds: [3, 4] });
  const all = parsePortalExpiryRequest({ allResults: true }, now);
  assert.ok(all.ok && all.target.all && all.rule.durationDays == null && all.rule.expiresAt == null);

  const released = { dateReleased: new Date("2026-10-01T00:00:00Z") };
  const byDays = effectivePortalExpiry(released, { durationDays: 30, expiresAt: null });
  assert.equal(byDays?.toISOString(), "2026-10-31T00:00:00.000Z");
  assert.equal(isPortalExpiredAt(byDays, now), false);
  assert.equal(isPortalExpiredAt(byDays, new Date("2026-11-01T00:00:00Z")), true);
  assert.equal(effectivePortalExpiry({ dateReleased: null }, { durationDays: 30, expiresAt: null }), null);
  const exact = new Date("2026-12-25T00:00:00Z");
  assert.equal(effectivePortalExpiry(released, { durationDays: 30, expiresAt: exact }), exact);
  assert.equal(effectivePortalExpiry(released, undefined), null);
});

test("expired results are blocked everywhere in the Patient Portal", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  assert.ok((portal.match(/await isResultPortalExpired\(/g) ?? []).length >= 4, "verify, download, file, access-code request");
  assert.ok((portal.match(/filterPortalUnexpired\(/g) ?? []).length >= 2, "results list and care history");
  const admin = read("artifacts/api-server/src/routes/admin.ts");
  assert.match(admin, /router\.put\("\/admin\/results\/portal-expiry", requireAuth, requireRole\("super_admin"\)/);
  assert.match(admin, /router\.get\("\/admin\/results\/portal-expiry", requireAuth, requireRole\("super_admin"\)/);
  assert.match(read("docs/migration/sql/022_result_portal_expiry.sql"), /ON DELETE CASCADE/);
});

test("admin Results Management offers row checkboxes, select all and an expiry dropdown", () => {
  const page = read("artifacts/ace-results-portal/src/pages/admin/results.tsx");
  assert.match(page, /aria-label="Select all results on this page"/);
  assert.match(page, /aria-label="Expiry duration"/);
  assert.match(page, /<option value="all">ALL results<\/option>/);
  assert.match(page, /allResults: true/);
  assert.doesNotMatch(page, /ADMIN_PENDING_RESULTS/);
});

test("staff patient page preview shows the result's assigned physicians", () => {
  const page = read("artifacts/ace-results-portal/src/pages/patients/detail.tsx");
  assert.match(page, /assignedPhysicians: r\.assignedPhysicians \?\? \[\]/);
  assert.match(page, /canAssign=\{canUpload\}/);
});

test("console fixes: dialog titles, controlled selects, socket cleanup, early token refresh", () => {
  for (const file of [
    "artifacts/ace-results-portal/src/components/layout/admin-layout.tsx",
    "artifacts/ace-results-portal/src/components/layout/patient-layout.tsx",
    "artifacts/ace-results-portal/src/components/layout/staff-layout.tsx",
  ]) {
    const text = read(file);
    assert.match(text, /<SheetTitle className="sr-only">/, file);
    assert.match(text, /<SheetDescription className="sr-only">/, file);
  }
  assert.match(read("artifacts/ace-results-portal/src/components/ui/command.tsx"), /<DialogTitle className="sr-only">/);
  for (const file of [
    "artifacts/ace-results-portal/src/pages/recover.tsx",
    "artifacts/ace-results-portal/src/pages/access.tsx",
    "artifacts/ace-results-portal/src/components/portal/contact-support-dialog.tsx",
  ]) {
    assert.doesNotMatch(read(file), /<Select value=\{[^}]*\|\| undefined\}/, file);
  }
  const live = read("artifacts/ace-results-portal/src/lib/message-live.ts");
  assert.match(live, /if \(ws\.readyState === WebSocket\.CONNECTING\) \{\s*ws\.onopen = \(\) => ws\.close\(\);/);
  const app = read("artifacts/ace-results-portal/src/App.tsx");
  assert.match(app, /expiresAt - Date\.now\(\) < TOKEN_REFRESH_SKEW_MS/);
  assert.match(app, /setUnauthorizedHandler\(sharedSessionRefresh\)/);
});
