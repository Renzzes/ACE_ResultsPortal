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
  accessCodeExpiresAt,
  accessCodeExpiredError,
  expiryForNewCode,
  isExpiredAt,
  parseAccessCodeExpiryRequest,
} from "../../artifacts/api-server/src/lib/result-access-code-expiry";
import {
  allowsPatientReplyOnThread,
  attachmentBelongsToPatient,
  buildResultCommentMessageBody,
  buildResultCommentNotification,
  displayBodyWithoutAttachmentMarker,
  isResultCommentSubject,
  parseResultAttachmentFromBody,
  RESULT_ATTACHMENT_MARKER,
} from "../../artifacts/api-server/src/lib/patient-result-comment";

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

test("published comment shows only the doctor, department, comment and document", () => {
  const body = buildResultCommentMessageBody({
    physicianName: "Dr. Synthetic, Ana",
    department: "Laboratory",
    category: "laboratory",
    originalFileName: "cbc.pdf",
    comment: "Values are within range.",
    resultId: 4242,
  });
  const patientVisible = displayBodyWithoutAttachmentMarker(body);
  assert.doesNotMatch(patientVisible, /ACE_RESULT_ATTACHMENT/);
  assert.doesNotMatch(patientVisible, /resultId/);
  assert.match(patientVisible, /Dr\. Synthetic, Ana \(Laboratory\) commented on cbc\.pdf/);
  assert.match(patientVisible, /Values are within range\./);

  assert.deepEqual(parseResultAttachmentFromBody(body), {
    resultId: 4242,
    originalFileName: "cbc.pdf",
    category: "laboratory",
    department: "Laboratory",
  });
  assert.equal(parseResultAttachmentFromBody(`${RESULT_ATTACHMENT_MARKER}{"resultId":0}`), null);
  assert.equal(parseResultAttachmentFromBody(`${RESULT_ATTACHMENT_MARKER}not-json`), null);

  const attachment = { resultId: 4242, originalFileName: "cbc.pdf", category: "laboratory" };
  assert.equal(attachmentBelongsToPatient(attachment, 7, 7), true);
  assert.equal(attachmentBelongsToPatient(attachment, 8, 7), false);
  assert.equal(attachmentBelongsToPatient(attachment, null, 7), false);
});

test("patient reply to a doctor comment is closed off — no env override left", () => {
  assert.equal(isResultCommentSubject("Result comment: cbc.pdf"), true);
  assert.equal(isResultCommentSubject("result comment: cbc.pdf"), true);
  assert.equal(isResultCommentSubject("Follow-up question"), false);
  assert.equal(allowsPatientReplyOnThread("Result comment: cbc.pdf"), false);
  assert.equal(allowsPatientReplyOnThread("cbc.pdf"), true);
  assert.equal(allowsPatientReplyOnThread(null), true);
  assert.doesNotMatch(
    read("artifacts/api-server/src/lib/patient-result-comment.ts"),
    /PORTAL_ALLOW_PATIENT_RESULT_COMMENT_REPLIES/,
  );

  const portal = read("artifacts/api-server/src/routes/portal-messages.ts");
  assert.match(portal, /if \(!allowsPatientReplyOnThread\(access\.thread\.subject\)\) \{/);
  assert.match(portal, /readOnly: !allowsPatientReplyOnThread\(t\.subject\)/);

  const page = read("artifacts/ace-results-portal/src/pages/portal/messages.tsx");
  assert.match(page, /activeThread\.readOnly \? \(/);
  assert.match(page, /Doctor comments on your results are read-only/);
  assert.match(page, /if \(!text \|\| activeId == null \|\| activeThread\?\.isClosed \|\| activeThread\?\.readOnly\) return;/);
  assert.match(page, /message\.attachment \? \(/);
  assert.match(page, /void openAttachment\(message\.attachment!\)/);
  assert.match(page, /whitespace-pre-wrap/);
});

test("doctor comments never appear in the staff Messages list or bell", () => {
  const staff = read("artifacts/api-server/src/routes/messages.ts");
  assert.match(staff, /const HIDDEN_SUBJECT_PREFIX = RESULT_COMMENT_SUBJECT_PREFIX;/);
  assert.match(staff, /excludeSubjectPrefix: HIDDEN_SUBJECT_PREFIX/);
  assert.match(staff, /if \(isResultCommentSubject\(thread\.subject\)\) \{/);

  const repo = read("lib/db/src/repos/messages.ts");
  assert.equal((repo.match(/@excludeSubjectPrefix IS NULL OR t\.subject NOT LIKE @excludeSubjectPrefix/g) ?? []).length, 3);
});

test("staff chat and patient comment threads never merge", () => {
  const threadLib = read("artifacts/api-server/src/lib/direct-thread.ts");
  assert.match(threadLib, /preferNewThreadWhen\?: \(/);
  for (const route of [
    "artifacts/api-server/src/routes/portal-messages.ts",
    "artifacts/api-server/src/routes/messages.ts",
  ]) {
    assert.match(
      read(route),
      /preferNewThreadWhen: \(existing\) => isResultCommentSubject\(existing\.subject\)/,
      route,
    );
  }
  const portal = read("artifacts/api-server/src/routes/portal-messages.ts");
  assert.match(portal, /isResultCommentSubject\(subjectResult\.value\) \? null : subjectResult\.value/);
});

test("service worker stays out of the request path", () => {
  const sw = read("artifacts/ace-results-portal/public/sw.js");
  assert.doesNotMatch(sw, /addEventListener\("fetch"/);
  assert.doesNotMatch(sw, /respondWith/);
});

test("patient dashboard Messages card lists the newest messages without scrolling", () => {
  const dashboard = read("artifacts/ace-results-portal/src/pages/portal/dashboard.tsx");
  const start = dashboard.indexOf('<h3 className="text-[15px] font-bold text-[#101D3A]">Messages</h3>');
  assert.ok(start > 0, "Messages heading missing");
  const card = dashboard.slice(start, dashboard.indexOf("</section>", start));
  assert.match(dashboard, /queryFn: \(\) => fetchPortalMessageThreads\(\{ page: 1, limit: 3 \}\)/);
  assert.match(card, /grid h-28 grid-rows-3/);
  assert.match(card, /overflow-hidden/);
  assert.doesNotMatch(card, /overflow-y-auto|overflow-auto|scroll/);
  assert.match(card, /recentThreads\.slice\(0, 3\)/);
  assert.match(card, /lastMessagePreview \?\? thread\.subject/);
  assert.match(card, /formatRelativeTime\(thread\.lastMessageAt \?\? thread\.updatedAt\)/);
  assert.match(card, /portal\/messages\?threadId=\$\{thread\.id\}/);
  assert.match(dashboard, /queryFn: \(\) => fetchPortalMessageThreads\(\{ page: 1, limit: 3 \}\)/);

  // Newest first comes from the repository ordering, not the page.
  const repo = read("lib/db/src/repos/messages.ts");
  assert.match(repo, /ORDER BY t\.updated_at DESC/);
});

test("access code expiry: request parsing", () => {
  assert.equal(parseAccessCodeExpiryRequest({}).ok, false);
  for (const bad of [0, 366, 2.5, "abc", -3]) {
    assert.equal(parseAccessCodeExpiryRequest({ resultIds: [1], durationDays: bad }).ok, false, String(bad));
  }
  for (const good of [30, 15, 7, 3, 1, 45, 365]) {
    const parsed = parseAccessCodeExpiryRequest({ resultIds: [1], durationDays: good });
    assert.ok(parsed.ok && parsed.durationDays === good, String(good));
  }
  const ids = parseAccessCodeExpiryRequest({ resultIds: [3, 3, "4", -1], durationDays: 7 });
  assert.deepEqual(ids.ok && ids.target, { all: false, resultIds: [3, 4] });
  const never = parseAccessCodeExpiryRequest({ allResults: true, durationDays: null });
  assert.ok(never.ok && never.target.all && never.durationDays == null);
});

test("access code expiry: window starts at issue, or when the rule is set for older codes", () => {
  const day = 24 * 60 * 60 * 1000;
  const issued = new Date("2026-10-01T00:00:00Z");
  const ruleSet = new Date("2026-10-21T00:00:00Z");
  const code = { accessCodeHash: "synthetic-hash", accessCodeIssuedAt: issued };

  // Existing code: fresh window from when the admin set the rule.
  const fromRule = accessCodeExpiresAt(code, { durationDays: 7, setAt: ruleSet });
  assert.equal(fromRule?.toISOString(), new Date(ruleSet.getTime() + 7 * day).toISOString());
  // Regenerated after the rule: full window from the new issue time.
  const regenerated = { accessCodeHash: "synthetic-hash-2", accessCodeIssuedAt: new Date("2026-10-25T00:00:00Z") };
  assert.equal(
    accessCodeExpiresAt(regenerated, { durationDays: 3, setAt: ruleSet })?.toISOString(),
    "2026-10-28T00:00:00.000Z",
  );
  // No rule → never expires; no code → nothing to expire.
  assert.equal(accessCodeExpiresAt(code, undefined), null);
  assert.equal(accessCodeExpiresAt({ accessCodeHash: null, accessCodeIssuedAt: null }, { durationDays: 1, setAt: ruleSet }), null);

  assert.equal(isExpiredAt(fromRule, new Date("2026-10-27T23:59:59Z")), false);
  assert.equal(isExpiredAt(fromRule, new Date("2026-10-28T00:00:00Z")), true);
  assert.equal(isExpiredAt(null), false);
  assert.equal(expiryForNewCode(ruleSet, { durationDays: 1, setAt: ruleSet })?.toISOString(), "2026-10-22T00:00:00.000Z");
  assert.match(accessCodeExpiredError(fromRule!), /expired on .*2026.*Forgot Access Code/);
});

test("expired codes cannot unlock or download, but results stay listed and codes can be re-requested", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts").replace(/\r\n/g, "\n");
  const section = (from: string, to: string) => {
    const start = portal.indexOf(from);
    assert.ok(start >= 0, `missing ${from}`);
    return portal.slice(start, portal.indexOf(to, start));
  };
  const verify = section('router.post("/portal/verify"', 'router.post("/portal/results/unlock"');
  assert.match(verify, /code: "ACCESS_CODE_EXPIRED"/);
  assert.ok(verify.indexOf("ACCESS_CODE_EXPIRED") < verify.indexOf("verifyResultAccessCode("), "expiry is checked before the code");
  assert.match(section('router.get("/portal/results/:id/download"', 'router.get("/portal/file/:token"'), /code: "ACCESS_CODE_EXPIRED"/);
  assert.match(section('router.get("/portal/file/:token"', 'router.post("/portal/change-password"'), /code: "ACCESS_CODE_EXPIRED"/);
  const list = section('router.get("/portal/results"', 'router.get("/portal/medications"');
  assert.match(list, /accessCodeExpiresAt: codeExpiresAt \? codeExpiresAt\.toISOString\(\) : null/);
  assert.match(list, /accessCodeExpired: isExpiredAt\(codeExpiresAt, now\)/);
  assert.doesNotMatch(portal, /filterPortalUnexpired|RESULT_PORTAL_EXPIRED/);
  assert.doesNotMatch(section('router.post("/portal/request-access-code"', 'router.post("/portal/logout"'), /ACCESS_CODE_EXPIRED/);

  const admin = read("artifacts/api-server/src/routes/admin.ts");
  assert.match(admin, /router\.put\("\/admin\/results\/access-code-expiry", requireAuth, requireRole\("super_admin"\)/);
  assert.match(admin, /router\.get\("\/admin\/results\/access-code-expiry", requireAuth, requireRole\("super_admin"\)/);
  const sqlText = read("docs/migration/sql/022_result_access_code_expiry.sql");
  assert.match(sqlText, /CREATE TABLE dbo\.result_access_code_expiry/);
  assert.match(sqlText, /CHECK \(duration_days BETWEEN 1 AND 365\)/);
  assert.match(sqlText, /ON DELETE CASCADE/);
  assert.equal(fs.existsSync(path.join(root, "docs/migration/sql/022_result_portal_expiry.sql")), false);
});

test("code expiry shows on the print header, the email and the patient portal", () => {
  const print = read("artifacts/api-server/src/lib/result-print.ts");
  assert.match(print, /"Expired" : "Valid until"/);
  assert.match(read("artifacts/api-server/src/routes/results.ts"), /codeValidUntil: await resultAccessCodeExpiresAt\(result\)/);
  const email = read("artifacts/api-server/src/lib/result-access-code.ts");
  assert.match(email, /Valid until: \$\{formatExpiryForPatient\(input\.validUntil\)\}/);
  const dialog = read("artifacts/ace-results-portal/src/components/portal/results-unlock-dialog.tsx");
  assert.match(dialog, /This access code has expired/);
  assert.match(dialog, /valid until \$\{expiryText\}/);
  const page = read("artifacts/ace-results-portal/src/pages/portal/results.tsx");
  assert.match(page, /Code expired — Request new code/);
  assert.match(page, /codeExpired=\{unlockRow\?\.accessCodeExpired === true\}/);
});

test("admin Results Management offers row checkboxes, select all and code expiry presets", () => {
  const page = read("artifacts/ace-results-portal/src/pages/admin/results.tsx");
  assert.match(page, /aria-label="Select all results on this page"/);
  assert.match(page, /aria-label="Access code expiry"/);
  for (const value of ["30", "15", "7", "3", "1", "custom", "none"]) {
    assert.match(page, new RegExp(`\\{ value: "${value}", label:`), value);
  }
  assert.match(page, /aria-label="Custom number of days"/);
  assert.match(page, /<option value="all">ALL results<\/option>/);
  assert.match(page, /allResults: true, durationDays/);
  assert.match(page, /\/api\/admin\/results\/access-code-expiry/);
  assert.doesNotMatch(page, /ADMIN_PENDING_RESULTS|portal-expiry/);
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
