/**
 * Server-side sanitizer for doctor notes (rich text from the Notes editor, including
 * "Insert HTML" / "Edit HTML"). The output is rebuilt from an allowlist: only the tags,
 * attributes and CSS properties below are ever emitted, text is always re-escaped, and
 * tags are balanced. Anything else is dropped (or, for script-like elements, removed
 * together with its content).
 */

export const MAX_NOTE_HTML_LENGTH = 900_000;
export const MAX_NOTE_TEXT_LENGTH = 50_000;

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

const STYLE_RULES: Record<string, RegExp> = {
  color: /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/i,
  "background-color": /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/i,
  "font-size": /^(\d{1,3}(\.\d{1,2})?(px|pt|em|rem|%)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large)$/i,
  "font-weight": /^(bold|bolder|lighter|normal|[1-9]00)$/i,
  "font-style": /^(italic|normal|oblique)$/i,
  "text-decoration": /^(none|underline|line-through|underline line-through|line-through underline)$/i,
  "text-decoration-line": /^(none|underline|line-through|underline line-through|line-through underline)$/i,
  "text-align": /^(left|right|center|justify|start|end)$/i,
  "margin-left": /^\d{1,4}(\.\d{1,2})?(px|em|rem)$/i,
  "padding-left": /^\d{1,4}(\.\d{1,2})?(px|em|rem)$/i,
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0",
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X"
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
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

type Attr = { name: string; value: string };

function parseAttributes(source: string): Attr[] {
  const attrs: Attr[] = [];
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const name = match[1].toLowerCase();
    const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    attrs.push({ name, value });
  }
  return attrs;
}

function renderAttributes(tag: string, attrs: Attr[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (name: string, value: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push(`${name}="${escapeAttr(value)}"`);
  };
  for (const { name, value } of attrs) {
    if (name === "style") {
      const style = sanitizeStyle(value);
      if (style) push("style", style);
    } else if (tag === "a" && name === "href") {
      const href = safeLinkHref(value);
      if (href) push("href", href);
    } else if (tag === "img" && name === "src") {
      const src = safeImageSrc(value);
      if (src) push("src", src);
    } else if (tag === "img" && name === "alt") {
      push("alt", value.slice(0, 200));
    } else if (tag === "img" && (name === "width" || name === "height")) {
      const n = boundedInt(value, 1, 4000);
      if (n) push(name, n);
    } else if ((tag === "td" || tag === "th") && (name === "colspan" || name === "rowspan")) {
      const n = boundedInt(value, 1, 50);
      if (n) push(name, n);
    }
  }
  if (tag === "a" && seen.has("href")) {
    push("target", "_blank");
    push("rel", "noopener noreferrer nofollow");
  }
  return out.length ? ` ${out.join(" ")}` : "";
}

/** Index just past the closing ">" of a tag starting at `start`, honoring quoted attribute values. */
function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "\"" || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
  }
  return -1;
}

export function sanitizeNoteHtml(input: string): string {
  const html = String(input ?? "");
  const out: string[] = [];
  const stack: string[] = [];
  let i = 0;

  const closeTo = (tag: string) => {
    const idx = stack.lastIndexOf(tag);
    if (idx < 0) return;
    while (stack.length > idx) out.push(`</${stack.pop()}>`);
  };

  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out.push(escapeText(decodeEntities(html.slice(i))));
      break;
    }
    if (lt > i) out.push(escapeText(decodeEntities(html.slice(i, lt))));

    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }

    const tagMatch = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(lt, lt + 40));
    if (!tagMatch) {
      if (html[lt + 1] === "!" || html[lt + 1] === "?") {
        const end = html.indexOf(">", lt);
        i = end < 0 ? html.length : end + 1;
      } else {
        out.push("&lt;");
        i = lt + 1;
      }
      continue;
    }

    const end = findTagEnd(html, lt + 1);
    if (end < 0) {
      i = html.length;
      break;
    }
    const closing = tagMatch[1] === "/";
    const tag = tagMatch[2].toLowerCase();
    const inner = html.slice(lt + tagMatch[0].length, end - 1);
    i = end;

    if (DROP_WITH_CONTENT.has(tag)) {
      if (!closing && !/\/\s*$/.test(inner)) {
        const closeRe = new RegExp(`</${tag}\\s*>`, "i");
        const rest = html.slice(i);
        const found = closeRe.exec(rest);
        i = found ? i + found.index + found[0].length : html.length;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;

    if (closing) {
      if (!VOID_TAGS.has(tag)) closeTo(tag);
      continue;
    }
    const attrs = renderAttributes(tag, parseAttributes(inner));
    if (tag === "img" && !attrs.includes(" src=")) continue;
    out.push(`<${tag}${attrs}>`);
    if (!VOID_TAGS.has(tag)) stack.push(tag);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join("");
}

/** Plain-text copy of sanitized note HTML (previews, search, empty checks). */
export function noteHtmlToText(sanitizedHtml: string): string {
  const withBreaks = sanitizedHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-4]|tr|blockquote|pre)>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(withBreaks)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type ParsedNoteBody =
  | { ok: true; html: string; text: string }
  | { ok: false; status: 400; error: string };

export function parseNoteBody(raw: unknown): ParsedNoteBody {
  if (typeof raw !== "string") return { ok: false, status: 400, error: "Note content is required." };
  if (raw.length > MAX_NOTE_HTML_LENGTH) {
    return { ok: false, status: 400, error: "This note is too large. Use smaller images or split it into several notes." };
  }
  const html = sanitizeNoteHtml(raw);
  const text = noteHtmlToText(html);
  if (!text && !/<(img|hr|table)\b/i.test(html)) {
    return { ok: false, status: 400, error: "Write something before saving the note." };
  }
  if (text.length > MAX_NOTE_TEXT_LENGTH) {
    return { ok: false, status: 400, error: "This note is too long. Split it into several notes." };
  }
  return { ok: true, html, text };
}
