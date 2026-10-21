/**
 * Browser-side cleanup for doctor-note HTML (paste, Insert HTML, Edit HTML, and rendering).
 * Parsing happens in an inert DOMParser document, so nothing runs or loads while it is read.
 * The server applies the same allowlist again before storing (api-server/src/lib/note-html.ts).
 */

const ALLOWED_TAGS = new Set([
  "p", "div", "br", "span", "b", "strong", "i", "em", "u", "s", "strike", "sub", "sup",
  "ul", "ol", "li", "blockquote", "a", "img", "table", "thead", "tbody", "tr", "th", "td",
  "hr", "pre", "code", "h1", "h2", "h3", "h4",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "noscript", "template",
  "svg", "math", "textarea", "select", "title", "head", "xmp", "noembed", "noframes", "plaintext",
]);

const COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/i;
const DECORATION = /^(none|underline|line-through|underline line-through|line-through underline)$/i;

const STYLE_RULES: Record<string, RegExp> = {
  color: COLOR,
  "background-color": COLOR,
  "font-size": /^(\d{1,3}(\.\d{1,2})?(px|pt|em|rem|%)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large)$/i,
  "font-weight": /^(bold|bolder|lighter|normal|[1-9]00)$/i,
  "font-style": /^(italic|normal|oblique)$/i,
  "text-decoration": DECORATION,
  "text-decoration-line": DECORATION,
  "text-align": /^(left|right|center|justify|start|end)$/i,
  "margin-left": /^\d{1,4}(\.\d{1,2})?(px|em|rem)$/i,
  "padding-left": /^\d{1,4}(\.\d{1,2})?(px|em|rem)$/i,
};

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeStyle(raw: string): string | null {
  const out: string[] = [];
  for (const declaration of raw.split(";")) {
    const idx = declaration.indexOf(":");
    if (idx <= 0) continue;
    const prop = declaration.slice(0, idx).trim().toLowerCase();
    const value = declaration.slice(idx + 1).trim().replace(/\s*!important$/i, "");
    const rule = STYLE_RULES[prop];
    if (!rule || !value || value.length > 64 || !rule.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.length ? out.join("; ") : null;
}

export function safeLinkHref(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 2048 || /[\u0000-\u001f\s]/.test(value)) return null;
  return /^(https?:\/\/|mailto:)/i.test(value) ? value : null;
}

function safeImageSrc(raw: string): string | null {
  const value = raw.trim();
  if (/^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value)) return value;
  if (/^https:\/\/[^\s"'<>]+$/i.test(value) && value.length <= 2048) return value;
  return null;
}

function boundedInt(raw: string, min: number, max: number): string | null {
  if (!/^\d{1,4}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= min && n <= max ? String(n) : null;
}

function renderAttributes(tag: string, el: Element): string {
  const out: string[] = [];
  const push = (name: string, value: string) => out.push(`${name}="${escapeAttr(value)}"`);
  const style = el.getAttribute("style");
  if (style) {
    const clean = sanitizeStyle(style);
    if (clean) push("style", clean);
  }
  if (tag === "a") {
    const href = safeLinkHref(el.getAttribute("href") ?? "");
    if (href) {
      push("href", href);
      push("target", "_blank");
      push("rel", "noopener noreferrer nofollow");
    }
  }
  if (tag === "img") {
    const src = safeImageSrc(el.getAttribute("src") ?? "");
    if (src) push("src", src);
    const alt = el.getAttribute("alt");
    if (alt) push("alt", alt.slice(0, 200));
    for (const name of ["width", "height"]) {
      const n = boundedInt(el.getAttribute(name) ?? "", 1, 4000);
      if (n) push(name, n);
    }
  }
  if (tag === "td" || tag === "th") {
    for (const name of ["colspan", "rowspan"]) {
      const n = boundedInt(el.getAttribute(name) ?? "", 1, 50);
      if (n) push(name, n);
    }
  }
  return out.length ? ` ${out.join(" ")}` : "";
}

function serialize(node: Node, out: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    out.push(escapeText(node.textContent ?? ""));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROP_WITH_CONTENT.has(tag)) return;
  if (!ALLOWED_TAGS.has(tag)) {
    el.childNodes.forEach((child) => serialize(child, out));
    return;
  }
  const attrs = renderAttributes(tag, el);
  if (tag === "img" && !attrs.includes(" src=")) return;
  out.push(`<${tag}${attrs}>`);
  if (VOID_TAGS.has(tag)) return;
  el.childNodes.forEach((child) => serialize(child, out));
  out.push(`</${tag}>`);
}

export function sanitizeNoteHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
  const out: string[] = [];
  doc.body.childNodes.forEach((child) => serialize(child, out));
  return out.join("");
}

export function plainTextToNoteHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `<div>${line ? escapeText(line) : "<br>"}</div>`)
    .join("");
}

export function noteHtmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${sanitizeNoteHtml(html)}`, "text/html");
  doc.body.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  doc.body.querySelectorAll("p, div, li, h1, h2, h3, h4, tr, blockquote, pre").forEach((el) => el.append("\n"));
  return (doc.body.textContent ?? "").replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

export function escapeHtml(value: string): string {
  return escapeAttr(value);
}
