/**
 * Doctor Portal Patient Results must show and deliver the same server-stamped PDF the Staff
 * Desk shows — and only there. The profile and default panes keep the plain file embed.
 * Synthetic source assertions only — no live DB.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const pane = read("artifacts/ace-results-portal/src/components/doctor/document-preview.tsx");
const resultsRoute = read("artifacts/api-server/src/routes/results.ts");
const resultAccess = read("artifacts/api-server/src/lib/result-access.ts");
const printReadyHelper = read("artifacts/ace-results-portal/src/components/staff/print-ready.ts");
const patientDetail = read("artifacts/ace-results-portal/src/pages/physician/patient-detail.tsx");
const physicianResults = read("artifacts/ace-results-portal/src/pages/physician/results.tsx");

test("Patient Results draws the stamped PDF with the app's own viewer", () => {
  assert.match(pane, /import \{ StaffPdfViewer \} from "@\/components\/staff\/pdf-viewer"/);
  assert.match(pane, /const stamped = variant === "results";/);
  assert.match(pane, /useStaffDocumentPreview\(stamped \? result\?\.id : null\)/);
  assert.match(pane, /<StaffPdfViewer url=\{preview\.url\} title=\{fileName\} onRequestPrint=\{onPrint\} \/>/);

  // Both the desktop pane and the mobile sheet pass variant="results", so neither can
  // silently keep the old embed.
  assert.match(physicianResults, /<DocumentPreviewPane\s+variant="results"/);
  assert.match(physicianResults, /<ResultPreviewSheet[\s\S]*?variant="results"/);
});

test("only Patient Results changes — the profile pane keeps the plain embed", () => {
  assert.match(patientDetail, /variant="profile"/);
  // The unstamped branch still renders the iframe-backed frame, so the Patient Profile
  // viewer is untouched.
  const frameSwitch = pane.slice(pane.indexOf("{stamped ? ("), pane.indexOf("<LiveDocumentFrame"));
  assert.ok(frameSwitch.length > 0, "stamped/unstamped frame branch is missing");
  assert.match(pane, /\) : \(\s*\n\s*<LiveDocumentFrame/);
  assert.match(pane, /<iframe\s+ref=\{iframeRef\}/);
});

test("print and download go through print-ready and never fall back to the original", () => {
  assert.match(pane, /fetchPrintReadyBlob\(result\.id, "print"\)/);
  assert.match(pane, /fetchPrintReadyBlob\(result\.id, "download"\)/);
  assert.match(pane, /openBlobForPrint\(outcome\.blob\)/);
  assert.match(pane, /downloadBlob\(outcome\.blob, result\.originalFileName\)/);

  // A failed stamp must surface a toast, not quietly print the unstamped file.
  const printHandler = pane.slice(pane.indexOf("const handlePrint = async ()"), pane.indexOf("const handleDownload = async ()"));
  assert.match(printHandler, /if \(!outcome\.ok\)/);
  assert.match(printHandler, /physicianPrintReadyMessage\(outcome\.status, outcome\.error\)/);
  assert.match(printHandler, /variant: "destructive"/);
  // The stamped branch returns before the legacy iframe print is reachable, so a physician
  // can never print the unstamped original.
  assert.ok(
    printHandler.indexOf("if (stamped)") < printHandler.indexOf("printPreview({"),
    "the stamped branch must guard the iframe print path",
  );

  // The legacy iframe print path survives only for the non-stamped variants.
  const legacyPrint = pane.slice(pane.indexOf("function printPreview("));
  assert.match(legacyPrint, /iframe\.contentWindow\.print\(\)/);

  const downloadHandler = pane.slice(pane.indexOf("const handleDownload = async ()"), pane.indexOf("const studyTitle ="));
  assert.ok(
    downloadHandler.indexOf("if (stamped)") < downloadHandler.indexOf("if (!liveUrl) return;"),
    "the stamped branch must guard the raw-file download",
  );
});

test("a physician reaches the stamped route under the same authorization as staff", () => {
  const slice = resultsRoute.slice(
    resultsRoute.indexOf('router.get("/results/:id/print-ready"'),
    resultsRoute.indexOf("export default router"),
  );
  // requireAuth + canAccessResult, no staff-only requireRole gate.
  assert.match(slice, /router\.get\("\/results\/:id\/print-ready", requireAuth, async/);
  assert.doesNotMatch(slice, /requireRole/);
  assert.match(slice, /const access = await canAccessResult\(req\.user!, result\)/);
  assert.match(slice, /revealResultAccessCodeForPrint\(result\)/);

  // canAccessResult has a physician branch, so the gate is real rather than permissive.
  assert.match(resultAccess, /if \(user\.role === "physician"\)/);
  assert.match(resultAccess, /if \(result\.status === "archived"\) return false/);

  // The stamp labels a physician delivery, and the audit trail records it.
  assert.match(slice, /action: asPreview \? "view" : "download"/);
});

test("a physician print never closes a staff Get Result appointment", () => {
  const slice = resultsRoute.slice(
    resultsRoute.indexOf('router.get("/results/:id/print-ready"'),
    resultsRoute.indexOf("export default router"),
  );
  assert.match(
    slice,
    /if \(!asPreview && req\.user!\.role !== "physician" && req\.user!\.role !== "patient"\) \{\s*\n\s*await recordGetResultServe/,
  );
});

test("a missing access code points a physician at Medical Records, not at a staff-only button", () => {
  const notice = pane.slice(
    pane.indexOf('stamped && preview.missingAccessCode'),
    pane.indexOf("min-h-0 flex-1 bg-[hsl(var(--doc-bg))]"),
  );
  assert.match(notice, /Document access code required/);
  assert.match(notice, /Ask Medical Records to issue one/);
  // "Regenerate Document Access Code" is a Staff Desk control a physician does not have.
  assert.doesNotMatch(notice, /Regenerate Document Access Code/);
  assert.match(printReadyHelper, /outcome\.status === 409/);
});
