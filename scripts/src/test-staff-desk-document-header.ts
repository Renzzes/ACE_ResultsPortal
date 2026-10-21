/**
 * Staff Desk print/download header: ACE branding + Staff – <department> + real access code.
 * Synthetic documents only — no live DB / patient files.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { DOMMatrix, Path2D, ImageData } from "@napi-rs/canvas";

Object.assign(globalThis, { DOMMatrix, Path2D, ImageData });
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");

const repoRoot = path.resolve(import.meta.dirname, "../..");
const standardFontDataUrl =
  path.join(
    repoRoot,
    "node_modules/.pnpm/pdfjs-dist@4.10.38/node_modules/pdfjs-dist/standard_fonts",
  ) + path.sep;

function read(rel: string): string {
  return fs.readFileSync(path.join(repoRoot, rel), "utf8");
}

async function loadPrintLib() {
  const modPath = path.join(repoRoot, "artifacts/api-server/src/lib/result-print.ts");
  return import(pathToFileURL(modPath).href) as Promise<{
    buildPrintReadyPdf: (input: {
      originalBytes: Buffer;
      fileType: "pdf" | "jpeg" | "png";
      accessCode: string;
      documentLabel: string;
      staffLabel?: string;
      logoPngBytes?: Buffer | null;
    }) => Promise<Uint8Array>;
    loadAceLogoPng: () => Buffer | null;
    computeContentScaleBelowHeader: (pageHeight: number, headerHeight?: number) => number;
    PRINT_HEADER_HEIGHT: number;
  }>;
}

async function makePagePdf(
  pages: Array<{ width: number; height: number; label: string; nearTop?: boolean }>,
): Promise<Buffer> {
  const src = await PDFDocument.create();
  const font = await src.embedFont(StandardFonts.Helvetica);
  for (const spec of pages) {
    const page = src.addPage([spec.width, spec.height]);
    const y = spec.nearTop ? spec.height - 24 : Math.max(24, spec.height / 2);
    page.drawText(spec.label, { x: 24, y, size: 11, font, color: rgb(0, 0, 0) });
  }
  return Buffer.from(await src.save());
}

async function loadLabelLib() {
  const modPath = path.join(repoRoot, "artifacts/api-server/src/lib/staff-document-label.ts");
  return import(pathToFileURL(modPath).href) as Promise<{
    formatStaffDocumentHeaderLabel: (resolution: {
      ok: boolean;
      kind?: string;
      department?: { name: string };
      role?: string;
      reason?: string;
    }) => string;
  }>;
}

async function pageText(pdfBytes: Uint8Array, pageNum: number): Promise<string> {
  const pdf = await getDocument({
    data: new Uint8Array(pdfBytes),
    useSystemFonts: false,
    disableFontFace: true,
    standardFontDataUrl,
  }).promise;
  const page = await pdf.getPage(pageNum);
  const content = await page.getTextContent();
  return content.items.map((item) => ("str" in item ? String(item.str) : "")).join(" ");
}

async function syntheticPdf(): Promise<Buffer> {
  const src = await PDFDocument.create();
  const font = await src.embedFont(StandardFonts.Helvetica);
  const page = src.addPage([612, 792]);
  page.drawText("SYNTHETIC CLINICAL CONTENT — DO NOT OBSCURE", {
    x: 48,
    y: 400,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });
  return Buffer.from(await src.save());
}

test("branding uses repository ACE logo and ACE Medical Center Cebu title", async () => {
  const { buildPrintReadyPdf, loadAceLogoPng } = await loadPrintLib();
  const logo = loadAceLogoPng();
  assert.ok(logo && logo.byteLength > 100, "ACE logo asset must resolve");
  assert.ok(
    fs.existsSync(path.join(repoRoot, "artifacts/api-server/assets/ace-logo.png")),
    "api-server assets/ace-logo.png present",
  );

  const stamped = await buildPrintReadyPdf({
    originalBytes: await syntheticPdf(),
    fileType: "pdf",
    accessCode: "ACE-BRAND-CODE",
    documentLabel: "brand.pdf",
    staffLabel: "Staff – Laboratory",
    logoPngBytes: logo,
  });
  const text = await pageText(stamped, 1);
  assert.match(text, /ACE Medical Center Cebu/);
  assert.match(text, /ACE-BRAND-CODE/);
  assert.doesNotMatch(text, /Admin Control/);
});

test("header says Staff – <department>, not Admin Control; missing dept is safe", async () => {
  const { formatStaffDocumentHeaderLabel } = await loadLabelLib();
  assert.equal(
    formatStaffDocumentHeaderLabel({
      ok: true,
      kind: "department",
      department: { name: "Laboratory" },
    }),
    "Staff – Laboratory",
  );
  assert.equal(
    formatStaffDocumentHeaderLabel({ ok: true, kind: "global" }),
    "Staff – Hospital Operations",
  );
  assert.equal(
    formatStaffDocumentHeaderLabel({ ok: true, kind: "not_department", role: "physician" }),
    "Staff – Physician",
  );
  assert.equal(formatStaffDocumentHeaderLabel({ ok: false, reason: "unknown" }), "Staff");
  assert.equal(
    formatStaffDocumentHeaderLabel({
      ok: true,
      kind: "department",
      department: { name: "   " },
    }),
    "Staff",
  );

  const { buildPrintReadyPdf } = await loadPrintLib();
  const stamped = await buildPrintReadyPdf({
    originalBytes: await syntheticPdf(),
    fileType: "pdf",
    accessCode: "ACE-DEPT-1",
    documentLabel: "d.pdf",
    staffLabel: "Staff – Medical Records",
  });
  const text = await pageText(stamped, 1);
  assert.match(text, /Staff – Medical Records/);
  assert.doesNotMatch(text, /Admin Control/);
  assert.doesNotMatch(text, /Reports & Analytics/);
});

test("two results receive their respective access codes (not hardcoded sample)", async () => {
  const { buildPrintReadyPdf } = await loadPrintLib();
  const original = await syntheticPdf();
  const a = await buildPrintReadyPdf({
    originalBytes: original,
    fileType: "pdf",
    accessCode: "CODE-RESULT-AAAA",
    documentLabel: "a.pdf",
    staffLabel: "Staff – Laboratory",
  });
  const b = await buildPrintReadyPdf({
    originalBytes: original,
    fileType: "pdf",
    accessCode: "CODE-RESULT-BBBB",
    documentLabel: "b.pdf",
    staffLabel: "Staff – Laboratory",
  });
  const textA = await pageText(a, 1);
  const textB = await pageText(b, 1);
  assert.match(textA, /CODE-RESULT-AAAA/);
  assert.doesNotMatch(textA, /CODE-RESULT-BBBB/);
  assert.match(textB, /CODE-RESULT-BBBB/);
  assert.doesNotMatch(textB, /CODE-RESULT-AAAA/);
  assert.doesNotMatch(textA, /ACE-2026-10-15/);
});

test("print-ready route keeps authorization + revealResultAccessCodeForPrint", () => {
  const route = read("artifacts/api-server/src/routes/results.ts");
  const slice = route.slice(route.indexOf('router.get("/results/:id/print-ready"'));
  assert.match(slice, /requireAuth/);
  assert.match(slice, /canAccessResult/);
  assert.match(slice, /revealResultAccessCodeForPrint/);
  assert.match(slice, /resolveStaffDocumentHeaderLabel/);
  assert.match(slice, /staffLabel/);
  assert.doesNotMatch(slice, /Admin Control/);
});

test("staff preview Print/Download require print-ready; no unstamped fallback", () => {
  const helper = read("artifacts/ace-results-portal/src/components/staff/print-ready.ts");
  assert.match(helper, /\/print-ready/);
  assert.match(helper, /ACCESS_TOKEN_KEY/);
  assert.match(helper, /Authorization/);
  assert.match(helper, /params\.set\("download", "1"\)/);
  assert.match(helper, /params\.set\("purpose", "preview"\)/);

  const preview = read("artifacts/ace-results-portal/src/components/staff/document-preview.tsx");
  assert.match(preview, /fetchPrintReadyBlob\(result\.id, "print"\)/);
  assert.match(preview, /fetchPrintReadyBlob\(result\.id, "download"\)/);
  assert.match(preview, /staffPrintReadyErrorMessage/);
  assert.match(preview, /Document access code required/);
  // Must not silently open/download the original preview URL or raw download URL on failure.
  assert.doesNotMatch(preview, /Fallback: original file/);
  assert.doesNotMatch(preview, /window\.open\(previewUrl/);
  assert.doesNotMatch(preview, /getResultDownloadUrl/);
});

test("Staff Desk result page Print/Download use the stamped PDF and preview shows the header", () => {
  const page = read("artifacts/ace-results-portal/src/pages/results/detail.tsx");
  assert.match(page, /useStaffDocumentPreview\(result\?\.id\)/);
  const handlers = page.slice(page.indexOf("const handleDownload"), page.indexOf("const handleArchive"));
  assert.match(handlers, /fetchPrintReadyBlob\(result\.id, "download"\)/);
  assert.match(handlers, /fetchPrintReadyBlob\(result\.id, "print"\)/);
  assert.match(handlers, /staffPrintReadyErrorMessage/);
  // The raw original must never be printed or downloaded from this page.
  assert.doesNotMatch(page, /getResultDownloadUrl/);
  assert.doesNotMatch(page, /window\.open\(previewUrl/);
  assert.match(page, /MissingAccessCodeNotice/);
});

test("print-ready previews are audited as views, not downloads", () => {
  const route = read("artifacts/api-server/src/routes/results.ts");
  const slice = route.slice(route.indexOf('router.get("/results/:id/print-ready"'));
  assert.match(slice, /asPreview = String\(req\.query\.purpose \?\? ""\) === "preview"/);
  assert.match(slice, /action: asPreview \? "view" : "download"/);
});

test("multipage PDF keeps page count; every page has Document Access Code", async () => {
  const { buildPrintReadyPdf } = await loadPrintLib();
  const src = await PDFDocument.create();
  for (let i = 0; i < 3; i++) {
    const page = src.addPage([400, 600]);
    page.drawText(`Scan page ${i + 1}`, { x: 40, y: 280, size: 12 });
  }
  const original = Buffer.from(await src.save());
  const code = "ACE-MULTI-HEADER";
  const stamped = await buildPrintReadyPdf({
    originalBytes: original,
    fileType: "pdf",
    accessCode: code,
    documentLabel: "multi.pdf",
    staffLabel: "Staff – Radiology",
  });
  const out = await PDFDocument.load(stamped);
  assert.equal(out.getPageCount(), 3);
  for (let i = 1; i <= 3; i++) {
    const text = await pageText(stamped, i);
    assert.match(text, /Document Access Code/);
    assert.match(text, new RegExp(code));
    assert.match(text, /Staff – Radiology/);
  }
});

test("original clinical content remains visible (not blanked)", async () => {
  const { buildPrintReadyPdf } = await loadPrintLib();
  const original = await syntheticPdf();
  const stamped = await buildPrintReadyPdf({
    originalBytes: original,
    fileType: "pdf",
    accessCode: "ACE-CONTENT-OK",
    documentLabel: "c.pdf",
    staffLabel: "Staff – Laboratory",
    logoPngBytes: null,
  });
  assert.ok(Buffer.compare(original, Buffer.from(stamped)) !== 0);
  assert.ok(stamped.byteLength > original.byteLength);
  const text = await pageText(stamped, 1);
  assert.match(text, /SYNTHETIC CLINICAL CONTENT/);
  assert.match(text, /Document Access Code/);
  assert.match(text, /ACE-CONTENT-OK/);
});

test("access code is not added to list/catalog routes as plaintext", () => {
  const portal = read("artifacts/api-server/src/routes/portal.ts");
  assert.match(portal, /router\.get\("\/portal\/results"/);
  assert.doesNotMatch(portal, /revealResultAccessCodeForPrint/);
});

test("layout scale never overlaps header for portrait, landscape, and short pages", async () => {
  const { computeContentScaleBelowHeader, PRINT_HEADER_HEIGHT, buildPrintReadyPdf } = await loadPrintLib();
  const cases = [
    { w: 612, h: 792, name: "portrait" },
    { w: 792, h: 612, name: "landscape" },
    { w: 400, h: 280, name: "short-landscape" },
    { w: 300, h: 300, name: "square-short" },
  ];
  for (const c of cases) {
    const scale = computeContentScaleBelowHeader(c.h);
    const contentTop = c.h * scale;
    const headerBottom = c.h - PRINT_HEADER_HEIGHT;
    assert.ok(contentTop <= headerBottom + 0.01, `${c.name}: content overlaps header`);
    assert.ok(scale > 0 && scale <= 1, `${c.name}: invalid scale ${scale}`);
  }

  const mixed = await makePagePdf([
    { width: 612, height: 792, label: "PORTRAIT-PAGE", nearTop: true },
    { width: 792, height: 612, label: "LANDSCAPE-PAGE", nearTop: true },
  ]);
  const stamped = await buildPrintReadyPdf({
    originalBytes: mixed,
    fileType: "pdf",
    accessCode: "ACE-MIXED-ORIENT",
    documentLabel: "mixed.pdf",
    staffLabel: "Staff – Laboratory",
    logoPngBytes: null,
  });
  const out = await PDFDocument.load(stamped);
  assert.equal(out.getPageCount(), 2);
  assert.equal(out.getPage(0).getSize().width, 612);
  assert.equal(out.getPage(0).getSize().height, 792);
  assert.equal(out.getPage(1).getSize().width, 792);
  assert.equal(out.getPage(1).getSize().height, 612);
  assert.match(await pageText(stamped, 1), /PORTRAIT-PAGE/);
  assert.match(await pageText(stamped, 1), /ACE-MIXED-ORIENT/);
  assert.match(await pageText(stamped, 2), /LANDSCAPE-PAGE/);
  assert.match(await pageText(stamped, 2), /ACE-MIXED-ORIENT/);
});

test("scanned/image wrap preserves access code and branding", async () => {
  const { buildPrintReadyPdf } = await loadPrintLib();
  // 1x1 PNG as a synthetic scanned image page.
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const stamped = await buildPrintReadyPdf({
    originalBytes: tinyPng,
    fileType: "png",
    accessCode: "ACE-SCAN-IMG-1",
    documentLabel: "scan.png",
    staffLabel: "Staff – Radiology",
    logoPngBytes: null,
  });
  const out = await PDFDocument.load(stamped);
  assert.equal(out.getPageCount(), 1);
  const text = await pageText(stamped, 1);
  assert.match(text, /ACE Medical Center Cebu/);
  assert.match(text, /Document Access Code/);
  assert.match(text, /ACE-SCAN-IMG-1/);
  assert.match(text, /Staff – Radiology/);
});

test("staffPrintReadyErrorMessage maps 401/403/404/409 without inventing codes", async () => {
  const modPath = path.join(
    repoRoot,
    "artifacts/ace-results-portal/src/components/staff/document-preview.tsx",
  );
  // Source-level checks (tsx cannot import the React component module cleanly without JSX transform).
  const src = fs.readFileSync(modPath, "utf8");
  assert.match(src, /status === 401/);
  assert.match(src, /status === 403/);
  assert.match(src, /status === 404/);
  assert.match(src, /status === 409/);
  assert.match(src, /Document access code required/);
  assert.doesNotMatch(src, /generateAccessCode|invent|ACE-2026-10-15/);
});

test("print-ready route denies unauthorized access and requires revealable code", () => {
  const route = read("artifacts/api-server/src/routes/results.ts");
  const slice = route.slice(route.indexOf('router.get("/results/:id/print-ready"'));
  assert.match(slice, /requireAuth/);
  assert.match(slice, /canAccessResult/);
  assert.match(slice, /denyAccess/);
  assert.match(slice, /revealResultAccessCodeForPrint/);
  assert.match(slice, /status\(409\)/);
  assert.match(slice, /resolveStaffDocumentHeaderLabel\(req\.user!\.role\)/);
});

test("patient portal unlock/download still independent of staff print-ready", () => {
  const portalAccess = read("artifacts/ace-results-portal/src/lib/portal-results-access.ts");
  assert.match(portalAccess, /unlockPortalResult/);
  assert.match(portalAccess, /getPortalResultAuthForRequest/);
  assert.doesNotMatch(portalAccess, /print-ready/);
  const portalRoute = read("artifacts/api-server/src/routes/portal.ts");
  assert.match(portalRoute, /verifyPortalResultAccessCode/);
  assert.doesNotMatch(portalRoute, /buildPrintReadyPdf/);
});
