import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Code,
  Eraser,
  Highlighter,
  ImagePlus,
  Indent,
  Italic,
  Link,
  List,
  ListOrdered,
  Minus,
  Outdent,
  Table,
  Type,
  Underline,
  Unlink,
  FileCode,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import {
  escapeHtml,
  noteHtmlToPlainText,
  plainTextToNoteHtml,
  safeLinkHref,
  sanitizeNoteHtml,
} from "@/lib/note-html";

export const NOTE_CONTENT_CLASSES =
  "text-sm leading-relaxed text-[hsl(var(--doc-text))] break-words " +
  "[&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-0.5 " +
  "[&_blockquote]:ml-8 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold " +
  "[&_h3]:font-semibold [&_h4]:font-semibold [&_a]:text-[hsl(var(--doc-blue))] [&_a]:underline " +
  "[&_hr]:my-3 [&_hr]:border-[hsl(var(--doc-border))] [&_img]:my-1 [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-md " +
  "[&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-[hsl(var(--doc-border))] " +
  "[&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_th]:border [&_th]:border-[hsl(var(--doc-border))] [&_th]:bg-[hsl(var(--doc-elevated))] " +
  "[&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-slate-100 " +
  "[&_pre]:p-2 [&_code]:rounded [&_code]:bg-slate-100 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[13px]";

const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36];
const DEFAULT_FONT_SIZE = 12;

const PALETTE = [
  "#000000", "#434343", "#666666", "#999999", "#cccccc", "#ffffff",
  "#980000", "#ff0000", "#ff9900", "#ffff00", "#00ff00", "#00ffff",
  "#4a86e8", "#0000ff", "#9900ff", "#ff00ff", "#0b5394", "#38761d",
  "#e6b8af", "#f4cccc", "#fce5cd", "#fff2cc", "#d9ead3", "#cfe2f3",
];

const MAX_IMAGE_EDGE = 1000;
const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;

function exec(command: string, value?: string) {
  document.execCommand(command, false, value);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the image"));
    reader.readAsDataURL(file);
  });
}

/** Downscale so one picture cannot exceed the note size limit. */
async function imageFileToDataUrl(file: File): Promise<string> {
  const source = await readFileAsDataUrl(file);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("This file is not a supported image"));
    img.src = source;
  });
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not process the image");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

function ToolButton({
  label,
  onClick,
  active,
  children,
  disabled,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex h-8 min-w-8 items-center justify-center gap-0.5 rounded-md px-1.5 text-[hsl(var(--doc-text))] transition-colors hover:bg-[hsl(var(--doc-elevated))] disabled:opacity-40 ${
        active ? "bg-[hsl(var(--doc-green-soft))] text-[hsl(var(--doc-green))]" : ""
      }`}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="mx-0.5 h-5 w-px bg-[hsl(var(--doc-border))]" aria-hidden />;
}

function ColorPicker({
  label,
  icon,
  onPick,
  disabled,
}: {
  label: string;
  icon: ReactNode;
  onPick: (color: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("#000000");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={label}
          aria-label={label}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          className="inline-flex h-8 items-center gap-0.5 rounded-md px-1.5 text-[hsl(var(--doc-text))] hover:bg-[hsl(var(--doc-elevated))] disabled:opacity-40"
        >
          {icon}
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-2" onOpenAutoFocus={(event) => event.preventDefault()}>
        <p className="mb-1.5 text-xs font-medium text-[hsl(var(--doc-text))]">{label}</p>
        <div className="grid grid-cols-6 gap-1">
          {PALETTE.map((color) => (
            <button
              key={color}
              type="button"
              title={color}
              aria-label={`${label} ${color}`}
              className="h-7 w-7 rounded border border-black/10"
              style={{ backgroundColor: color }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onPick(color);
                setOpen(false);
              }}
            />
          ))}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <input
            type="color"
            aria-label={`Custom ${label.toLowerCase()}`}
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            className="h-7 w-10 cursor-pointer rounded border border-black/10 bg-transparent"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 flex-1 text-xs"
            onClick={() => {
              onPick(custom);
              setOpen(false);
            }}
          >
            Use custom color
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

type DialogKind = "link" | "insertHtml" | "editHtml" | "table" | null;

/**
 * Rich-text input for doctor notes. Output is sanitized HTML (see lib/note-html.ts);
 * the server sanitizes again before saving.
 */
export function RichTextEditor({
  initialHtml,
  resetKey,
  onChange,
  placeholder = "Write a note…",
  disabled,
  minHeight = 160,
}: {
  initialHtml: string;
  /** Change to reload `initialHtml` into the editor (e.g. after saving). */
  resetKey: string | number;
  onChange: (html: string) => void;
  placeholder?: string;
  disabled?: boolean;
  minHeight?: number;
}) {
  const { toast } = useToast();
  const editorRef = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [plainText, setPlainText] = useState(false);
  const [plainValue, setPlainValue] = useState("");
  const [isEmpty, setIsEmpty] = useState(true);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [active, setActive] = useState({ bold: false, italic: false, underline: false, ul: false, ol: false });

  const [dialog, setDialog] = useState<DialogKind>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkText, setLinkText] = useState("");
  const [htmlDraft, setHtmlDraft] = useState("");
  const [tableRows, setTableRows] = useState("3");
  const [tableCols, setTableCols] = useState("3");

  const emit = () => {
    const el = editorRef.current;
    if (!el) return;
    const text = (el.textContent ?? "").replace(/\u200b/g, "").trim();
    setIsEmpty(!text && !el.querySelector("img, hr, table"));
    onChangeRef.current(el.innerHTML);
  };

  useEffect(() => {
    setPlainText(false);
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = sanitizeNoteHtml(initialHtml);
    emit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const refreshActive = () => {
    try {
      setActive({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        underline: document.queryCommandState("underline"),
        ul: document.queryCommandState("insertUnorderedList"),
        ol: document.queryCommandState("insertOrderedList"),
      });
    } catch {
      // queryCommandState can throw when the selection is outside a document.
    }
  };

  useEffect(() => {
    const onSelection = () => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return;
      savedRange.current = range.cloneRange();
      refreshActive();
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, []);

  const restoreSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const range = savedRange.current;
    const sel = window.getSelection();
    if (!sel) return;
    if (range && el.contains(range.commonAncestorContainer)) {
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      const end = document.createRange();
      end.selectNodeContents(el);
      end.collapse(false);
      sel.removeAllRanges();
      sel.addRange(end);
    }
  };

  const run = (command: string, value?: string) => {
    restoreSelection();
    exec("styleWithCSS", "true");
    exec(command, value);
    emit();
    refreshActive();
  };

  const insertHtml = (html: string) => {
    restoreSelection();
    exec("insertHTML", html);
    emit();
  };

  const applyFontSize = (size: number) => {
    restoreSelection();
    exec("styleWithCSS", "false");
    exec("fontSize", "7");
    const el = editorRef.current;
    el?.querySelectorAll('font[size="7"]').forEach((font) => {
      const span = document.createElement("span");
      span.style.fontSize = `${size}px`;
      while (font.firstChild) span.appendChild(font.firstChild);
      font.replaceWith(span);
    });
    exec("styleWithCSS", "true");
    setFontSize(size);
    emit();
  };

  const selectedText = () => {
    const range = savedRange.current;
    return range ? range.toString() : "";
  };

  const openLinkDialog = () => {
    setLinkText(selectedText());
    setLinkUrl("https://");
    setDialog("link");
  };

  const applyLink = () => {
    const raw = linkUrl.trim();
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    const href = safeLinkHref(withScheme);
    if (!href) {
      toast({ title: "Enter a web address that starts with http://, https:// or mailto:", variant: "destructive" });
      return;
    }
    const label = linkText.trim() || href;
    setDialog(null);
    const range = savedRange.current;
    if (range && !range.collapsed && range.toString() === linkText) {
      run("createLink", href);
      editorRef.current?.querySelectorAll("a").forEach((a) => {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer nofollow");
      });
      emit();
    } else {
      insertHtml(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(label)}</a>&nbsp;`);
    }
  };

  const applyInsertHtml = () => {
    const clean = sanitizeNoteHtml(htmlDraft);
    setDialog(null);
    if (clean) insertHtml(clean);
  };

  const applyEditHtml = () => {
    const el = editorRef.current;
    setDialog(null);
    if (!el) return;
    el.innerHTML = sanitizeNoteHtml(htmlDraft);
    emit();
  };

  const applyTable = () => {
    const rows = Math.min(20, Math.max(1, parseInt(tableRows, 10) || 3));
    const cols = Math.min(10, Math.max(1, parseInt(tableCols, 10) || 3));
    const head = `<tr>${"<th><br></th>".repeat(cols)}</tr>`;
    const body = Array.from({ length: Math.max(0, rows - 1) }, () => `<tr>${"<td><br></td>".repeat(cols)}</tr>`).join("");
    setDialog(null);
    insertHtml(`<table><thead>${head}</thead><tbody>${body}</tbody></table><div><br></div>`);
  };

  const insertCode = () => {
    const text = selectedText();
    if (text && !text.includes("\n")) {
      insertHtml(`<code>${escapeHtml(text)}</code>&nbsp;`);
    } else {
      insertHtml(`<pre><code>${escapeHtml(text || "code")}</code></pre><div><br></div>`);
    }
  };

  const onPickImage = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: "Choose an image file (PNG, JPG, GIF or WebP).", variant: "destructive" });
      return;
    }
    if (file.size > MAX_IMAGE_FILE_BYTES) {
      toast({ title: "Image is too large (max 10 MB).", variant: "destructive" });
      return;
    }
    try {
      const dataUrl = await imageFileToDataUrl(file);
      insertHtml(`<img src="${dataUrl}" alt="${escapeHtml(file.name)}">`);
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Could not insert the image", variant: "destructive" });
    }
  };

  const togglePlainText = () => {
    const el = editorRef.current;
    if (!plainText) {
      const html = el?.innerHTML ?? "";
      setPlainValue(noteHtmlToPlainText(html));
      setPlainText(true);
      onChangeRef.current(plainTextToNoteHtml(noteHtmlToPlainText(html)));
      return;
    }
    setPlainText(false);
    if (el) el.innerHTML = plainTextToNoteHtml(plainValue);
    emit();
  };

  const formatting = disabled || plainText;

  return (
    <div className="rounded-xl border border-[hsl(var(--doc-border))] bg-white focus-within:border-[hsl(var(--doc-green))]">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-[hsl(var(--doc-border))] px-1.5 py-1" role="toolbar" aria-label="Note formatting">
        <ToolButton label="Bold (Ctrl+B)" onClick={() => run("bold")} active={active.bold} disabled={formatting}>
          <Bold className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Italic (Ctrl+I)" onClick={() => run("italic")} active={active.italic} disabled={formatting}>
          <Italic className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Underline (Ctrl+U)" onClick={() => run("underline")} active={active.underline} disabled={formatting}>
          <Underline className="h-4 w-4" />
        </ToolButton>
        <ColorPicker
          label="Text color"
          icon={<Type className="h-4 w-4" />}
          onPick={(color) => run("foreColor", color)}
          disabled={formatting}
        />
        <ColorPicker
          label="Highlight color"
          icon={<Highlighter className="h-4 w-4" />}
          onPick={(color) => run("hiliteColor", color)}
          disabled={formatting}
        />
        <Divider />
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={formatting}>
            <button
              type="button"
              title="Font size"
              aria-label="Font size"
              onMouseDown={(event) => event.preventDefault()}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-sm text-[hsl(var(--doc-text))] hover:bg-[hsl(var(--doc-elevated))] disabled:opacity-40"
            >
              {fontSize}
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-64 overflow-y-auto" onCloseAutoFocus={(event) => event.preventDefault()}>
            {FONT_SIZES.map((size) => (
              <DropdownMenuItem key={size} onSelect={() => applyFontSize(size)}>
                <span style={{ fontSize: Math.min(size, 20) }}>{size}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={formatting}>
            <button
              type="button"
              title="Align"
              aria-label="Align"
              onMouseDown={(event) => event.preventDefault()}
              className="inline-flex h-8 items-center gap-0.5 rounded-md px-1.5 text-[hsl(var(--doc-text))] hover:bg-[hsl(var(--doc-elevated))] disabled:opacity-40"
            >
              <AlignLeft className="h-4 w-4" />
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={(event) => event.preventDefault()}>
            <DropdownMenuItem onSelect={() => run("justifyLeft")}><AlignLeft className="mr-2 h-4 w-4" />Align left</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("justifyCenter")}><AlignCenter className="mr-2 h-4 w-4" />Align center</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("justifyRight")}><AlignRight className="mr-2 h-4 w-4" />Align right</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("justifyFull")}><AlignJustify className="mr-2 h-4 w-4" />Justify</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <ToolButton label="Bulleted list" onClick={() => run("insertUnorderedList")} active={active.ul} disabled={formatting}>
          <List className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Numbered list" onClick={() => run("insertOrderedList")} active={active.ol} disabled={formatting}>
          <ListOrdered className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Increase indent" onClick={() => run("indent")} disabled={formatting}>
          <Indent className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Decrease indent" onClick={() => run("outdent")} disabled={formatting}>
          <Outdent className="h-4 w-4" />
        </ToolButton>
        <Divider />
        <ToolButton label="Insert image" onClick={() => fileRef.current?.click()} disabled={formatting}>
          <ImagePlus className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Clear formatting" onClick={() => { run("removeFormat"); run("unlink"); }} disabled={formatting}>
          <Eraser className="h-4 w-4" />
        </ToolButton>
        <Divider />
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={formatting}>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-sm text-[hsl(var(--doc-text))] hover:bg-[hsl(var(--doc-elevated))] disabled:opacity-40"
            >
              Insert
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={(event) => event.preventDefault()}>
            <DropdownMenuItem onSelect={openLinkDialog}><Link className="mr-2 h-4 w-4" />Insert link</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("unlink")}><Unlink className="mr-2 h-4 w-4" />Remove link</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => { setHtmlDraft(""); setDialog("insertHtml"); }}>
              <FileCode className="mr-2 h-4 w-4" />Insert HTML
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { setHtmlDraft(editorRef.current?.innerHTML ?? ""); setDialog("editHtml"); }}>
              <FileCode className="mr-2 h-4 w-4" />Edit HTML
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setDialog("table")}><Table className="mr-2 h-4 w-4" />Insert table</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("insertHorizontalRule")}><Minus className="mr-2 h-4 w-4" />Insert horizontal rule</DropdownMenuItem>
            <DropdownMenuItem onSelect={insertCode}><Code className="mr-2 h-4 w-4" />Insert code</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="ml-auto" />
        <label className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-[hsl(var(--doc-text))] hover:bg-[hsl(var(--doc-elevated))]">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-[hsl(var(--doc-green))]"
            checked={plainText}
            disabled={disabled}
            onChange={togglePlainText}
          />
          Plain text
        </label>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="hidden"
          onChange={(event) => {
            void onPickImage(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>

      {plainText ? (
        <textarea
          value={plainValue}
          disabled={disabled}
          onChange={(event) => {
            setPlainValue(event.target.value);
            onChangeRef.current(plainTextToNoteHtml(event.target.value));
          }}
          placeholder={placeholder}
          aria-label="Note (plain text)"
          className="block w-full resize-y rounded-b-xl bg-white px-3 py-2 text-sm text-[hsl(var(--doc-text))] outline-none"
          style={{ minHeight }}
        />
      ) : null}
      <div className={`relative ${plainText ? "hidden" : ""}`}>
        {isEmpty ? (
          <p className="pointer-events-none absolute left-3 top-2 text-sm doc-muted" aria-hidden>
            {placeholder}
          </p>
        ) : null}
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label="Note"
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={emit}
          onBlur={emit}
          onKeyUp={refreshActive}
          onPaste={(event) => {
            event.preventDefault();
            const html = event.clipboardData.getData("text/html");
            const text = event.clipboardData.getData("text/plain");
            if (html) exec("insertHTML", sanitizeNoteHtml(html));
            else exec("insertText", text);
            emit();
          }}
          onDrop={(event) => event.preventDefault()}
          className={`max-h-[28rem] overflow-y-auto px-3 py-2 outline-none ${NOTE_CONTENT_CLASSES}`}
          style={{ minHeight, fontSize: DEFAULT_FONT_SIZE + 2 }}
        />
      </div>

      <Dialog open={dialog === "link"} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent className="doctor-shell max-w-md">
          <DialogHeader>
            <DialogTitle>Insert link</DialogTitle>
            <DialogDescription>Links open in a new tab.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="note-link-url">Web address</Label>
              <Input id="note-link-url" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} autoFocus />
            </div>
            <div className="space-y-1">
              <Label htmlFor="note-link-text">Text to display</Label>
              <Input id="note-link-text" value={linkText} onChange={(event) => setLinkText(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button type="button" onClick={applyLink}>Insert link</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "insertHtml" || dialog === "editHtml"} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent className="doctor-shell max-w-2xl">
          <DialogHeader>
            <DialogTitle>{dialog === "editHtml" ? "Edit HTML" : "Insert HTML"}</DialogTitle>
            <DialogDescription>
              Scripts, forms, embedded frames and unsafe links are removed automatically.
            </DialogDescription>
          </DialogHeader>
          <textarea
            value={htmlDraft}
            onChange={(event) => setHtmlDraft(event.target.value)}
            rows={14}
            spellCheck={false}
            aria-label="HTML source"
            className="w-full rounded-lg border border-[hsl(var(--doc-border))] bg-white px-3 py-2 font-mono text-xs outline-none focus:border-[hsl(var(--doc-green))]"
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button type="button" onClick={dialog === "editHtml" ? applyEditHtml : applyInsertHtml}>
              {dialog === "editHtml" ? "Apply changes" : "Insert"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "table"} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent className="doctor-shell max-w-sm">
          <DialogHeader>
            <DialogTitle>Insert table</DialogTitle>
            <DialogDescription>The first row is a header row.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="note-table-rows">Rows</Label>
              <Input id="note-table-rows" type="number" min={1} max={20} value={tableRows} onChange={(event) => setTableRows(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="note-table-cols">Columns</Label>
              <Input id="note-table-cols" type="number" min={1} max={10} value={tableCols} onChange={(event) => setTableCols(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button type="button" onClick={applyTable}>Insert table</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
