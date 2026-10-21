import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

/** Compact branded header (~reference Staff Desk layout). */
export const PRINT_HEADER_HEIGHT = 58;
const HEADER_HEIGHT = PRINT_HEADER_HEIGHT;

/**
 * Uniform scale so original page content fits entirely below the header band
 * with no overlap. Never use a floor that exceeds the available content height.
 */
export function computeContentScaleBelowHeader(pageHeight: number, headerHeight = HEADER_HEIGHT): number {
  if (!(pageHeight > 0) || !(headerHeight >= 0)) return 1;
  if (headerHeight >= pageHeight) return 0.5;
  return Math.min(1, (pageHeight - headerHeight) / pageHeight);
}
const BRAND_GREEN = rgb(0.03, 0.4, 0.27);
const BRAND_MAROON = rgb(0.55, 0.08, 0.2);
const MUTED = rgb(0.42, 0.48, 0.46);
const PANEL_BG = rgb(0.992, 0.94, 0.945);
const PANEL_BORDER = rgb(0.78, 0.45, 0.5);
const CODE_BG = rgb(0.55, 0.08, 0.2);

export type BuildPrintReadyPdfInput = {
  originalBytes: Buffer;
  fileType: "pdf" | "jpeg" | "png";
  accessCode: string;
  documentLabel: string;
  /** e.g. "Staff – Laboratory". Omit or pass empty to render "Staff". */
  staffLabel?: string;
  /** Optional PNG bytes for ACE logo; resolved from assets when omitted. */
  logoPngBytes?: Buffer | null;
};

/**
 * Build a print-ready PDF with ACE branding + Document Access Code on every page.
 * Does not modify the original stored file bytes passed in.
 */
export async function buildPrintReadyPdf(input: BuildPrintReadyPdfInput): Promise<Uint8Array> {
  const logoBytes = input.logoPngBytes === undefined ? loadAceLogoPng() : input.logoPngBytes;
  const staffLabel = normalizeStaffLabel(input.staffLabel);
  if (input.fileType === "pdf") {
    return stampPdfPages(input.originalBytes, input.accessCode, staffLabel, logoBytes);
  }
  return wrapImageAsPrintPdf(
    input.originalBytes,
    input.fileType,
    input.accessCode,
    input.documentLabel,
    staffLabel,
    logoBytes,
  );
}

/** Resolve ACE logo PNG from known package / repo paths (no network). */
export function loadAceLogoPng(): Buffer | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "assets/ace-logo.png"), // bundled dist/index.mjs + dist/assets
    path.resolve(here, "../assets/ace-logo.png"), // src/lib → api-server/assets
    path.resolve(here, "../../assets/ace-logo.png"),
    path.resolve(process.cwd(), "assets/ace-logo.png"),
    path.resolve(process.cwd(), "artifacts/api-server/assets/ace-logo.png"),
    path.resolve(process.cwd(), "artifacts/ace-results-portal/public/ACE-NOBG.png"),
    path.resolve(process.cwd(), "artifacts/ace-results-portal/public/logo_ace.png"),
    path.resolve(process.cwd(), "public/ACE-NOBG.png"),
    path.resolve(process.cwd(), "public/logo_ace.png"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return fs.readFileSync(candidate);
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

function normalizeStaffLabel(label: string | undefined): string {
  const trimmed = label?.trim();
  if (!trimmed) return "Staff";
  if (/^admin control/i.test(trimmed)) return "Staff";
  return trimmed;
}

async function stampPdfPages(
  originalBytes: Buffer,
  accessCode: string,
  staffLabel: string,
  logoBytes: Buffer | null,
): Promise<Uint8Array> {
  const src = await PDFDocument.load(originalBytes, { ignoreEncryption: true });
  const stamped = await PDFDocument.create();
  const bold = await stamped.embedFont(StandardFonts.HelveticaBold);
  const regular = await stamped.embedFont(StandardFonts.Helvetica);
  const logo = logoBytes ? await embedLogo(stamped, logoBytes) : null;
  const pageCount = src.getPageCount();

  for (let i = 0; i < pageCount; i++) {
    const srcPage = src.getPage(i);
    const { width, height } = srcPage.getSize();
    const scale = computeContentScaleBelowHeader(height);
    const page = stamped.addPage([width, height]);

    // Draw original content first (below header), then header on top so the
    // brand band always owns the reserved strip without content bleed-through.
    const embeddedPage = await stamped.embedPage(srcPage);
    page.drawPage(embeddedPage, {
      x: (width - width * scale) / 2,
      y: 0,
      xScale: scale,
      yScale: scale,
    });

    drawBrandedHeader(page, {
      width,
      height,
      accessCode,
      staffLabel,
      bold,
      regular,
      logo,
    });
  }

  return stamped.save();
}

async function wrapImageAsPrintPdf(
  bytes: Buffer,
  fileType: "jpeg" | "png",
  accessCode: string,
  documentLabel: string,
  staffLabel: string,
  logoBytes: Buffer | null,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const { width, height } = page.getSize();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const logo = logoBytes ? await embedLogo(doc, logoBytes) : null;

  drawBrandedHeader(page, {
    width,
    height,
    accessCode,
    staffLabel,
    bold,
    regular,
    logo,
  });

  const image = fileType === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const maxW = width - 48;
  const maxH = height - HEADER_HEIGHT - 48;
  const scale = Math.min(maxW / image.width, maxH / image.height);
  const drawW = image.width * scale;
  const drawH = image.height * scale;
  page.drawImage(image, {
    x: (width - drawW) / 2,
    y: Math.max(28, (height - HEADER_HEIGHT - drawH) / 2),
    width: drawW,
    height: drawH,
  });
  page.drawText(documentLabel.slice(0, 80), {
    x: 14,
    y: 14,
    size: 8,
    font: regular,
    color: MUTED,
  });
  return doc.save();
}

async function embedLogo(doc: PDFDocument, pngBytes: Buffer): Promise<PDFImage | null> {
  try {
    return await doc.embedPng(pngBytes);
  } catch {
    return null;
  }
}

function drawBrandedHeader(
  page: PDFPage,
  input: {
    width: number;
    height: number;
    accessCode: string;
    staffLabel: string;
    bold: PDFFont;
    regular: PDFFont;
    logo: PDFImage | null;
  },
): void {
  const { width, height, accessCode, staffLabel, bold, regular, logo } = input;
  const top = height;
  const headerBottom = height - HEADER_HEIGHT;

  page.drawRectangle({
    x: 0,
    y: headerBottom,
    width,
    height: HEADER_HEIGHT,
    color: rgb(1, 1, 1),
  });

  let textLeft = 14;
  if (logo) {
    const logoH = 28;
    const logoW = (logo.width / logo.height) * logoH;
    page.drawImage(logo, {
      x: 12,
      y: headerBottom + (HEADER_HEIGHT - logoH) / 2 + 2,
      width: Math.min(logoW, 42),
      height: logoH,
    });
    textLeft = 12 + Math.min(logoW, 42) + 8;
  }

  page.drawText("ACE Medical Center Cebu", {
    x: textLeft,
    y: top - 18,
    size: 11,
    font: bold,
    color: BRAND_GREEN,
  });
  page.drawText(staffLabel.slice(0, 64), {
    x: textLeft,
    y: top - 32,
    size: 8,
    font: regular,
    color: MUTED,
  });

  const code = accessCode.trim().slice(0, 48);
  const codeSize = 9;
  const codeWidth = bold.widthOfTextAtSize(code, codeSize);
  const panelPadX = 10;
  const codePadX = 8;
  const panelInnerW = Math.max(codeWidth + codePadX * 2, 108);
  const panelW = panelInnerW + panelPadX * 2 + 18;
  const panelH = 40;
  const panelX = Math.max(textLeft + 8, width - panelW - 12);
  const panelY = headerBottom + (HEADER_HEIGHT - panelH) / 2 + 1;

  page.drawRectangle({
    x: panelX,
    y: panelY,
    width: panelW,
    height: panelH,
    color: PANEL_BG,
    borderColor: PANEL_BORDER,
    borderWidth: 0.8,
  });

  // Simple lock glyph (body + shackle) — no emoji font dependency.
  const lockX = panelX + 8;
  const lockY = panelY + 14;
  page.drawRectangle({
    x: lockX,
    y: lockY,
    width: 8,
    height: 7,
    color: BRAND_MAROON,
  });
  page.drawRectangle({
    x: lockX + 1.5,
    y: lockY + 6,
    width: 5,
    height: 5,
    borderColor: BRAND_MAROON,
    borderWidth: 1.2,
  });

  page.drawText("Document Access Code", {
    x: panelX + 22,
    y: panelY + panelH - 13,
    size: 7,
    font: bold,
    color: BRAND_MAROON,
  });

  const codeBoxX = panelX + 22;
  const codeBoxY = panelY + 6;
  const codeBoxW = panelInnerW;
  const codeBoxH = 16;
  page.drawRectangle({
    x: codeBoxX,
    y: codeBoxY,
    width: codeBoxW,
    height: codeBoxH,
    color: CODE_BG,
  });
  page.drawText(code, {
    x: codeBoxX + (codeBoxW - codeWidth) / 2,
    y: codeBoxY + 4.5,
    size: codeSize,
    font: bold,
    color: rgb(1, 1, 1),
  });

  // Dual brand rule (green over maroon), matching reference separator.
  page.drawRectangle({
    x: 0,
    y: headerBottom + 2,
    width,
    height: 2,
    color: BRAND_GREEN,
  });
  page.drawRectangle({
    x: 0,
    y: headerBottom,
    width,
    height: 2,
    color: BRAND_MAROON,
  });
}
