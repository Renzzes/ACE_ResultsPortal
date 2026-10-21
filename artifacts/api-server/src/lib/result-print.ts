import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";

/** US Letter ("short" bond paper), in PDF points. */
export const PAPER_PORTRAIT = { width: 612, height: 792 } as const;

/** "Narrow" page margins (Word preset): 0.5 in on every side. */
export const PRINT_MARGIN = 36;

const MARGIN_X = PRINT_MARGIN;
const MARGIN_TOP = PRINT_MARGIN;
const MARGIN_BOTTOM = PRINT_MARGIN;
const HEADER_BAND = 48;
const RULE_GAP = 4;
const RULE_HEIGHT = 2.5;
const CONTENT_GAP = 8;
/** Footer baseline sits inside the bottom margin so the document keeps the full area. */
const FOOTER_BASELINE = 16;

/** Space reserved at the top of every page (margin + header + rule + gap). */
export const PRINT_HEADER_HEIGHT = MARGIN_TOP + HEADER_BAND + RULE_GAP + RULE_HEIGHT + CONTENT_GAP;

/**
 * Uniform scale so content of the given height fits below the header band.
 * Kept for layout checks; page layout itself uses computeContentPlacement.
 */
export function computeContentScaleBelowHeader(pageHeight: number, headerHeight = PRINT_HEADER_HEIGHT): number {
  if (!(pageHeight > 0) || !(headerHeight >= 0)) return 1;
  if (headerHeight >= pageHeight) return 0.5;
  return Math.min(1, (pageHeight - headerHeight) / pageHeight);
}

export type ContentBox = { x: number; y: number; width: number; height: number };

/** Area for the original document: inside the 0.5 in margins and below the header. */
export function contentBoxForPage(pageWidth: number, pageHeight: number): ContentBox {
  return {
    x: MARGIN_X,
    y: MARGIN_BOTTOM,
    width: pageWidth - MARGIN_X * 2,
    height: pageHeight - PRINT_HEADER_HEIGHT - MARGIN_BOTTOM,
  };
}

/**
 * Fit a source of (width × height) to fill the box with one uniform scale: as large as
 * possible without cropping or distorting. Centered horizontally, aligned to the top.
 */
export function computeContentPlacement(
  sourceWidth: number,
  sourceHeight: number,
  box: ContentBox,
): { x: number; y: number; width: number; height: number; scale: number } {
  const scale = Math.min(box.width / sourceWidth, box.height / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + box.height - height,
    width,
    height,
    scale,
  };
}

/** Letter page in the same orientation as the source. */
export function paperSizeFor(sourceWidth: number, sourceHeight: number): [number, number] {
  return sourceWidth > sourceHeight
    ? [PAPER_PORTRAIT.height, PAPER_PORTRAIT.width]
    : [PAPER_PORTRAIT.width, PAPER_PORTRAIT.height];
}

const BRAND_GREEN = rgb(0.03, 0.4, 0.27);
const BRAND_MAROON = rgb(0.55, 0.08, 0.2);
const TEXT_DARK = rgb(0.09, 0.13, 0.11);
const MUTED = rgb(0.42, 0.48, 0.46);
const PANEL_BG = rgb(0.992, 0.94, 0.945);
const PANEL_BORDER = rgb(0.78, 0.45, 0.5);
const CODE_BG = rgb(0.55, 0.08, 0.2);

export type PrintTimestamp = {
  /** e.g. "Printed", "Downloaded", "Generated". */
  label: string;
  at: Date;
};

export type BuildPrintReadyPdfInput = {
  originalBytes: Buffer;
  fileType: "pdf" | "jpeg" | "png";
  accessCode: string;
  documentLabel: string;
  /** e.g. "Staff – Laboratory". Omit or pass empty to render "Staff". */
  staffLabel?: string;
  /** Optional PNG bytes for ACE logo; resolved from assets when omitted. */
  logoPngBytes?: Buffer | null;
  /** When set, shown in the header (Philippine time). */
  timestamp?: PrintTimestamp;
  /** When the access code expires; shown as "Valid until …" under the code. */
  codeValidUntil?: Date | null;
};

/** "Oct 31, 2026" in Philippine time. */
export function formatValidUntilDate(at: Date): string {
  return at.toLocaleDateString("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** "Oct 21, 2026, 6:22 PM" in Philippine time, regardless of server timezone. */
export function formatPrintTimestamp(at: Date): string {
  return at.toLocaleString("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Build a print-ready PDF with ACE branding + Document Access Code on every page.
 * Does not modify the original stored file bytes passed in.
 */
export async function buildPrintReadyPdf(input: BuildPrintReadyPdfInput): Promise<Uint8Array> {
  const logoBytes = input.logoPngBytes === undefined ? loadAceLogoPng() : input.logoPngBytes;
  const header: HeaderContent = {
    accessCode: input.accessCode.trim().slice(0, 48),
    staffLabel: normalizeStaffLabel(input.staffLabel),
    timestampLine: input.timestamp
      ? `${input.timestamp.label}: ${formatPrintTimestamp(input.timestamp.at)}`
      : null,
    documentLabel: input.documentLabel,
    validUntilLine: input.codeValidUntil
      ? `${input.codeValidUntil.getTime() <= Date.now() ? "Expired" : "Valid until"} ${formatValidUntilDate(input.codeValidUntil)}`
      : null,
  };
  if (input.fileType === "pdf") {
    return stampPdfPages(input.originalBytes, header, logoBytes);
  }
  return wrapImageAsPrintPdf(input.originalBytes, input.fileType, header, logoBytes);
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
    path.resolve(process.cwd(), "artifacts/ace-results-portal/public/ace-icon-512.png"),
    path.resolve(process.cwd(), "public/ace-icon-512.png"),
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

type HeaderContent = {
  accessCode: string;
  staffLabel: string;
  timestampLine: string | null;
  documentLabel: string;
  validUntilLine: string | null;
};

type Fonts = { bold: PDFFont; regular: PDFFont };

async function stampPdfPages(
  originalBytes: Buffer,
  header: HeaderContent,
  logoBytes: Buffer | null,
): Promise<Uint8Array> {
  const src = await PDFDocument.load(originalBytes, { ignoreEncryption: true });
  const stamped = await PDFDocument.create();
  const fonts = {
    bold: await stamped.embedFont(StandardFonts.HelveticaBold),
    regular: await stamped.embedFont(StandardFonts.Helvetica),
  };
  const logo = logoBytes ? await embedLogo(stamped, logoBytes) : null;
  const pageCount = src.getPageCount();

  for (let i = 0; i < pageCount; i++) {
    const srcPage = src.getPage(i);
    // The visible area is the CropBox; embedding it avoids printing hidden margins.
    const crop = srcPage.getCropBox();
    const rotation = (((srcPage.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
    const quarterTurn = rotation === 90 || rotation === 270;
    // Size as displayed (a /Rotate 90 page shows its width as height).
    const shownW = quarterTurn ? crop.height : crop.width;
    const shownH = quarterTurn ? crop.width : crop.height;

    const [pageW, pageH] = paperSizeFor(shownW, shownH);
    const page = stamped.addPage([pageW, pageH]);
    const place = computeContentPlacement(shownW, shownH, contentBoxForPage(pageW, pageH));

    const embedded = await stamped.embedPage(srcPage, {
      left: crop.x,
      bottom: crop.y,
      right: crop.x + crop.width,
      top: crop.y + crop.height,
    });
    page.drawPage(embedded, {
      ...rotatedOrigin(rotation, place, crop.width * place.scale, crop.height * place.scale),
      xScale: place.scale,
      yScale: place.scale,
      rotate: degrees(-rotation),
    });

    drawBrandedHeader(page, header, fonts, logo);
    drawFooter(page, header.documentLabel, fonts, i + 1, pageCount);
  }

  return stamped.save();
}

/**
 * pdf-lib rotates drawn pages about their bottom-left corner (counter-clockwise for positive
 * degrees). /Rotate is clockwise, so we rotate by -angle and shift the origin so the rotated
 * content lands exactly in the placement box.
 */
function rotatedOrigin(
  rotation: 0 | 90 | 180 | 270,
  box: { x: number; y: number },
  drawnW: number,
  drawnH: number,
): { x: number; y: number } {
  switch (rotation) {
    case 90:
      return { x: box.x, y: box.y + drawnW };
    case 180:
      return { x: box.x + drawnW, y: box.y + drawnH };
    case 270:
      return { x: box.x + drawnH, y: box.y };
    default:
      return { x: box.x, y: box.y };
  }
}

async function wrapImageAsPrintPdf(
  bytes: Buffer,
  fileType: "jpeg" | "png",
  header: HeaderContent,
  logoBytes: Buffer | null,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fonts = {
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    regular: await doc.embedFont(StandardFonts.Helvetica),
  };
  const logo = logoBytes ? await embedLogo(doc, logoBytes) : null;
  const image = fileType === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);

  const [pageW, pageH] = paperSizeFor(image.width, image.height);
  const page = doc.addPage([pageW, pageH]);
  const place = computeContentPlacement(image.width, image.height, contentBoxForPage(pageW, pageH));
  page.drawImage(image, { x: place.x, y: place.y, width: place.width, height: place.height });

  drawBrandedHeader(page, header, fonts, logo);
  drawFooter(page, header.documentLabel, fonts, 1, 1);
  return doc.save();
}

async function embedLogo(doc: PDFDocument, pngBytes: Buffer): Promise<PDFImage | null> {
  try {
    return await doc.embedPng(pngBytes);
  } catch {
    return null;
  }
}

function fitText(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}…`, size) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}…`;
}

function drawBrandedHeader(page: PDFPage, header: HeaderContent, fonts: Fonts, logo: PDFImage | null): void {
  const { width, height } = page.getSize();
  const { bold, regular } = fonts;
  const bandTop = height - MARGIN_TOP;
  const bandBottom = bandTop - HEADER_BAND;
  const bandMid = (bandTop + bandBottom) / 2;
  const left = MARGIN_X;
  const right = width - MARGIN_X;

  // Opaque band so nothing from the source shows through behind the header.
  const bandFloor = bandBottom - RULE_GAP - RULE_HEIGHT;
  page.drawRectangle({ x: 0, y: bandFloor, width, height: height - bandFloor, color: rgb(1, 1, 1) });

  // Logo: fixed height, vertically centered in the band.
  let textLeft = left;
  if (logo) {
    // Fit inside 56 × 40 pt, keeping the logo's proportions.
    const scale = Math.min(56 / logo.width, 40 / logo.height);
    const logoW = logo.width * scale;
    const logoH = logo.height * scale;
    page.drawImage(logo, { x: left, y: bandMid - logoH / 2, width: logoW, height: logoH });
    textLeft = left + logoW + 10;
  }

  // Access-code panel, right-aligned and vertically centered.
  const codeSize = 10;
  const codeWidth = bold.widthOfTextAtSize(header.accessCode, codeSize);
  const codeBoxW = Math.max(codeWidth + 20, 112);
  const panelW = codeBoxW + 36;
  // The optional "Valid until" line sits under the code box; the panel stays inside the 48 pt band.
  const validLineH = header.validUntilLine ? 8 : 0;
  const panelH = 40 + validLineH;
  const panelX = right - panelW;
  const panelY = bandMid - panelH / 2;
  page.drawRectangle({
    x: panelX,
    y: panelY,
    width: panelW,
    height: panelH,
    color: PANEL_BG,
    borderColor: PANEL_BORDER,
    borderWidth: 0.8,
  });
  // Lock glyph (body + shackle) — no emoji font dependency.
  const lockX = panelX + 9;
  const lockY = panelY + validLineH + 13;
  page.drawRectangle({ x: lockX, y: lockY, width: 9, height: 7.5, color: BRAND_MAROON });
  page.drawRectangle({
    x: lockX + 1.75,
    y: lockY + 6.5,
    width: 5.5,
    height: 5.5,
    borderColor: BRAND_MAROON,
    borderWidth: 1.2,
  });
  const innerX = panelX + 26;
  page.drawText("Document Access Code", {
    x: innerX,
    y: panelY + panelH - 12,
    size: 7.5,
    font: bold,
    color: BRAND_MAROON,
  });
  const codeBoxY = panelY + validLineH + 5;
  const codeBoxH = 17;
  page.drawRectangle({ x: innerX, y: codeBoxY, width: codeBoxW, height: codeBoxH, color: CODE_BG });
  page.drawText(header.accessCode, {
    x: innerX + (codeBoxW - codeWidth) / 2,
    y: codeBoxY + (codeBoxH - codeSize * 0.7) / 2,
    size: codeSize,
    font: bold,
    color: rgb(1, 1, 1),
  });
  if (header.validUntilLine) {
    const validSize = 6.5;
    const validText = fitText(header.validUntilLine, regular, validSize, codeBoxW);
    page.drawText(validText, {
      x: innerX + (codeBoxW - regular.widthOfTextAtSize(validText, validSize)) / 2,
      y: panelY + 4,
      size: validSize,
      font: regular,
      color: BRAND_MAROON,
    });
  }

  // Text block (title / department / timestamp), centered as a block on the band midline.
  const textMax = panelX - 12 - textLeft;
  const lines: Array<{ text: string; size: number; font: PDFFont; color: ReturnType<typeof rgb>; gap: number }> = [
    { text: "ACE Medical Center Cebu", size: 13, font: bold, color: BRAND_GREEN, gap: 0 },
    { text: header.staffLabel.slice(0, 64), size: 9, font: regular, color: TEXT_DARK, gap: 5.5 },
  ];
  if (header.timestampLine) {
    lines.push({ text: header.timestampLine, size: 7.5, font: regular, color: MUTED, gap: 4.5 });
  }
  const blockH = lines.reduce((sum, l) => sum + l.size * 0.72 + l.gap, 0);
  let baseline = bandMid + blockH / 2;
  for (const line of lines) {
    baseline -= line.gap + line.size * 0.72;
    page.drawText(fitText(line.text, line.font, line.size, textMax), {
      x: textLeft,
      y: baseline,
      size: line.size,
      font: line.font,
      color: line.color,
    });
  }

  // Brand rule aligned to the content margins: green with a maroon accent at the right.
  const ruleY = bandBottom - RULE_GAP - RULE_HEIGHT;
  const ruleW = right - left;
  const greenW = ruleW * 0.78;
  page.drawRectangle({ x: left, y: ruleY, width: greenW, height: RULE_HEIGHT, color: BRAND_GREEN });
  page.drawRectangle({ x: left + greenW, y: ruleY, width: ruleW - greenW, height: RULE_HEIGHT, color: BRAND_MAROON });
}

function drawFooter(page: PDFPage, documentLabel: string, fonts: Fonts, pageNumber: number, pageCount: number): void {
  const { width } = page.getSize();
  const y = FOOTER_BASELINE;
  const size = 7;
  const pageText = `Page ${pageNumber} of ${pageCount}`;
  const pageTextW = fonts.regular.widthOfTextAtSize(pageText, size);
  page.drawText(pageText, { x: width - MARGIN_X - pageTextW, y, size, font: fonts.regular, color: MUTED });
  page.drawText(fitText(documentLabel, fonts.regular, size, width - MARGIN_X * 2 - pageTextW - 16), {
    x: MARGIN_X,
    y,
    size,
    font: fonts.regular,
    color: MUTED,
  });
}
