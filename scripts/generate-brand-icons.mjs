/**
 * Generate favicons / app icons and the print-header logo from one source PNG.
 *
 * Usage (from scripts/): node generate-brand-icons.mjs <source.png>
 *
 * Outputs:
 *   artifacts/ace-results-portal/public/ace-icon-{32,192,512}.png  (transparent, square)
 *   artifacts/ace-results-portal/public/ace-icon-180.png            (white, iOS home screen)
 *   artifacts/ace-results-portal/public/favicon_ace_logo.png        (= 192, legacy name)
 *   artifacts/api-server/assets/ace-logo.png                        (trimmed, print header)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2];
if (!source || !fs.existsSync(source)) {
  console.error("Usage: node generate-brand-icons.mjs <source.png>");
  process.exit(1);
}

const img = await loadImage(fs.readFileSync(source));

/** Bounding box of visible (non-transparent, non-white) pixels. */
function contentBox(image) {
  const c = createCanvas(image.width, image.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  let minX = image.width, minY = image.height, maxX = -1, maxY = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      const visible = data[i + 3] > 16 && !(data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245);
      if (visible) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w: image.width, h: image.height };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

const box = contentBox(img);

function square(size, { padding = 0.08, background = null } = {}) {
  const c = createCanvas(size, size);
  const ctx = c.getContext("2d");
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const inner = size * (1 - padding * 2);
  const scale = Math.min(inner / box.w, inner / box.h);
  const w = box.w * scale;
  const h = box.h * scale;
  ctx.drawImage(img, box.x, box.y, box.w, box.h, (size - w) / 2, (size - h) / 2, w, h);
  return c.toBuffer("image/png");
}

function trimmed(height) {
  const scale = height / box.h;
  const w = Math.round(box.w * scale);
  const c = createCanvas(w, height);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, box.x, box.y, box.w, box.h, 0, 0, w, height);
  return c.toBuffer("image/png");
}

const pub = path.join(root, "artifacts/ace-results-portal/public");
const outputs = {
  [path.join(pub, "ace-icon-32.png")]: square(32, { padding: 0.04 }),
  [path.join(pub, "ace-icon-192.png")]: square(192),
  [path.join(pub, "ace-icon-512.png")]: square(512),
  [path.join(pub, "ace-icon-180.png")]: square(180, { padding: 0.12, background: "#ffffff" }),
  [path.join(pub, "favicon_ace_logo.png")]: square(192),
  [path.join(root, "artifacts/api-server/assets/ace-logo.png")]: trimmed(240),
};

for (const [file, bytes] of Object.entries(outputs)) {
  fs.writeFileSync(file, bytes);
  console.log(`[brand-icons] ${path.relative(root, file)} (${bytes.length} bytes)`);
}
