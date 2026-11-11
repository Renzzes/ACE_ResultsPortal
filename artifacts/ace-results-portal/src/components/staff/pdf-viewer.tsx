import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { ChevronLeft, ChevronRight, Maximize, PanelLeft, ZoomIn, ZoomOut } from "lucide-react";
import { staffPdfViewerSrc } from "@/components/staff/print-ready";

/**
 * Staff document viewer drawn by the app instead of the browser plugin.
 *
 * A native PDF embed carries its own Print button, and nothing that happens inside it
 * reaches the API, so a handover made from there never closes the patient's Get Result
 * appointment. Rendering the pages ourselves keeps Print and Download on the portal side,
 * where they record the delivery.
 */

type Pdfjs = typeof import("pdfjs-dist");

let pdfjsLoader: Promise<Pdfjs> | null = null;

export async function loadPdfjs(): Promise<Pdfjs> {
  if (!pdfjsLoader) {
    pdfjsLoader = (async () => {
      const pdfjs = await import("pdfjs-dist");
      const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    })().catch((error) => {
      pdfjsLoader = null;
      throw error;
    });
  }
  return pdfjsLoader;
}

const PAGE_PADDING = 24;
/** Fallback before the strip is measured; the strip re-sizes thumbnails to fit its own box. */
const THUMB_WIDTH = 84;
const THUMB_STRIP_PADDING = 16;
const THUMB_RING = 2;
const THUMB_MAX_WIDTH = 92;
const ZOOM_STEPS = [50, 67, 80, 100, 125, 150, 200, 300, 400];

type CanvasPageProps = {
  doc: PDFDocumentProxy;
  pageNumber: number;
  /** Container width a page is fitted to; zoom is a percentage of it. Omit with fixedWidth for a thumbnail. */
  fitWidth?: number;
  /** Zoom percentage of the fitted width, or null while fitted to the container. */
  zoom?: number | null;
  fixedWidth?: number;
  showPlaceholder?: boolean;
  /** Draw without waiting for the observer; keeps the first pages from ever showing blank. */
  eager?: boolean;
  active?: boolean;
  onSelect?: (pageNumber: number) => void;
  onRenderError?: (message: string) => void;
};

function PdfCanvasPage({
  doc,
  pageNumber,
  fitWidth,
  zoom,
  fixedWidth,
  showPlaceholder,
  eager,
  active,
  onSelect,
  onRenderError,
}: CanvasPageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [nearby, setNearby] = useState(Boolean(eager));

  useEffect(() => {
    let cancelled = false;
    void doc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 1 });
        setNatural({ width: viewport.width, height: viewport.height });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || nearby) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNearby(true);
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, [nearby]);

  const width = fixedWidth ?? (fitWidth != null ? (fitWidth * (zoom ?? 100)) / 100 : 0);
  const scale = natural && natural.width > 0 && width > 0 ? width / natural.width : 1;

  useEffect(() => {
    if (!nearby || !natural || width <= 0) return;
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    void doc
      .getPage(pageNumber)
      .then(async (page) => {
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const viewport = page.getViewport({ scale });
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * pixelRatio);
        canvas.height = Math.floor(viewport.height * pixelRatio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        const context = canvas.getContext("2d");
        if (!context) return;
        const task = page.render({
          canvasContext: context,
          viewport,
          transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0],
        });
        renderTask = task;
        await task.promise;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const name = error instanceof Error ? error.name : "";
        if (name === "RenderingCancelledException" || name === "AbortException") return;
        onRenderError?.(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, nearby, natural, scale, width, onRenderError]);

  const style = natural ? { width, height: natural.height * scale } : { width, height: 0 };

  return (
    <div
      ref={frameRef}
      data-page={pageNumber}
      style={style}
      onClick={onSelect ? () => onSelect(pageNumber) : undefined}
      className={`relative shrink-0 overflow-hidden bg-white ${
        onSelect ? "cursor-pointer" : "shadow-[0_1px_4px_rgba(0,0,0,0.45)]"
      } ${onSelect && active ? "ring-2 ring-[#1a73e8]" : ""}`}
    >
      <canvas ref={canvasRef} className="block" />
      {showPlaceholder && !nearby ? (
        <span className="absolute inset-0 flex items-center justify-center text-[11px] text-[#5f6368]">
          Page {pageNumber}
        </span>
      ) : null}
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded text-[#3c4043] hover:enabled:bg-[#e8eaed] disabled:opacity-30"
    >
      {children}
    </button>
  );
}

export type StaffPdfViewerProps = {
  url: string;
  title: string;
  className?: string;
  /** Ctrl/Cmd+P is routed here so the stamped PDF is the only thing that can be printed. */
  onRequestPrint?: () => void | Promise<void>;
};

export function StaffPdfViewer({ url, title, className, onRequestPrint }: StaffPdfViewerProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [mode, setMode] = useState<"loading" | "canvas" | "fallback">("loading");
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageText, setPageText] = useState("1");
  const [zoom, setZoom] = useState<number | null>(null);
  const [showThumbs, setShowThumbs] = useState(true);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [thumbWidth, setThumbWidth] = useState(THUMB_WIDTH);
  const scrollRef = useRef<HTMLDivElement>(null);
  const thumbsRef = useRef<HTMLDivElement>(null);
  const scrollToPageRef = useRef<number | null>(null);

  // Stable identity: PdfCanvasPage keeps it in its render effect dependencies.
  const handleRenderError = useCallback(() => setMode("fallback"), []);

  useEffect(() => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    setMode("loading");
    setDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageText("1");
    setZoom(null);

    void (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const task = pdfjs.getDocument({ url });
        loadingTask = task;
        const loaded = await task.promise;
        if (cancelled) {
          void loaded.destroy();
          return;
        }
        opened = loaded;
        setNumPages(loaded.numPages);
        setDoc(loaded);
        setMode("canvas");
      } catch {
        if (!cancelled) setMode("fallback");
      }
    })();

    return () => {
      cancelled = true;
      if (opened) void opened.destroy();
      else if (loadingTask) void loadingTask.destroy();
    };
  }, [url]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || mode !== "canvas") return;
    const measure = () => setAvailableWidth(Math.max(scroller.clientWidth - PAGE_PADDING, 0));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [mode]);

  // Thumbnails are sized from the strip's own content box, so its scrollbar can never
  // cover a page preview or the selection outline.
  useEffect(() => {
    const strip = thumbsRef.current;
    if (!strip || !showThumbs) return;
    const measure = () => {
      const inner = strip.clientWidth - THUMB_STRIP_PADDING - THUMB_RING * 2;
      setThumbWidth(Math.max(Math.min(inner, THUMB_MAX_WIDTH), 48));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [showThumbs, numPages]);

  useEffect(() => {
    if (!onRequestPrint) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
        void onRequestPrint();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onRequestPrint]);

  const scrollToPage = (page: number, smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const target = Math.min(Math.max(page, 1), Math.max(numPages, 1));
    const frame = scroller.querySelector<HTMLElement>(`[data-page="${target}"]`);
    if (!frame) return;
    scroller.scrollTo({ top: frame.offsetTop - 12, behavior: smooth ? "smooth" : "auto" });
    setCurrentPage(target);
    setPageText(String(target));
  };

  useEffect(() => {
    const pending = scrollToPageRef.current;
    if (pending == null) return;
    scrollToPageRef.current = null;
    scrollToPage(pending, false);
    // Runs after the canvases are re-measured for the new zoom.
  }, [zoom, numPages]);

  const applyZoom = (next: number | null) => {
    scrollToPageRef.current = currentPage;
    setZoom(next);
  };

  const stepZoom = (direction: 1 | -1) => {
    const current = zoom ?? 100;
    const candidates =
      direction === 1
        ? ZOOM_STEPS.filter((step) => step > current + 1)
        : ZOOM_STEPS.filter((step) => step < current - 1).reverse();
    const target = candidates[0] ?? current;
    if (target !== current) applyZoom(target);
  };

  const handleScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const midpoint = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
    let visible = 1;
    for (const frame of Array.from(scroller.querySelectorAll<HTMLElement>("[data-page]"))) {
      if (frame.getBoundingClientRect().top <= midpoint) visible = Number(frame.dataset.page);
      else break;
    }
    setCurrentPage(visible);
    setPageText(String(visible));
  };

  if (mode === "fallback") {
    return (
      <iframe
        title={title}
        src={staffPdfViewerSrc(url)}
        className={`h-full w-full border-0 bg-white ${className ?? ""}`}
      />
    );
  }

  const pages = doc
    ? Array.from({ length: numPages }, (_, index) => (
        <PdfCanvasPage
          key={index + 1}
          doc={doc}
          pageNumber={index + 1}
          fitWidth={availableWidth}
          zoom={zoom}
          eager={index < 3}
          onRenderError={handleRenderError}
          showPlaceholder
        />
      ))
    : null;

  const thumbs = doc
    ? Array.from({ length: numPages }, (_, index) => (
        <PdfCanvasPage
          key={index + 1}
          doc={doc}
          pageNumber={index + 1}
          fixedWidth={thumbWidth}
          eager={index < 6}
          active={index + 1 === currentPage}
          onSelect={scrollToPage}
        />
      ))
    : null;

  return (
    <div
      className={`flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-[#dadce0] bg-white ${
        className ?? ""
      }`}
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-[#dadce0] bg-[#f8f9fa] px-2 py-1.5">
        <ToolButton label={showThumbs ? "Hide page list" : "Show page list"} onClick={() => setShowThumbs((open) => !open)}>
          <PanelLeft className="h-4 w-4" />
        </ToolButton>
        <span className="mx-1 h-5 w-px bg-[#dadce0]" />
        <ToolButton label="Previous page" disabled={currentPage <= 1} onClick={() => scrollToPage(currentPage - 1)}>
          <ChevronLeft className="h-4 w-4" />
        </ToolButton>
        <input
          aria-label="Page number"
          value={pageText}
          onChange={(event) => setPageText(event.target.value.replace(/[^0-9]/g, ""))}
          onBlur={() => scrollToPage(Number(pageText) || currentPage)}
          onKeyDown={(event) => {
            if (event.key === "Enter") scrollToPage(Number(pageText) || currentPage);
          }}
          className="h-7 w-10 rounded border border-[#dadce0] bg-white text-center text-xs text-[#3c4043] focus:border-[#1a73e8] focus:outline-none"
        />
        <span className="text-xs text-[#5f6368]">/ {numPages || "-"}</span>
        <ToolButton
          label="Next page"
          disabled={currentPage >= numPages}
          onClick={() => scrollToPage(currentPage + 1)}
        >
          <ChevronRight className="h-4 w-4" />
        </ToolButton>
        <span className="mx-1 h-5 w-px bg-[#dadce0]" />
        <ToolButton label="Zoom out" onClick={() => stepZoom(-1)}>
          <ZoomOut className="h-4 w-4" />
        </ToolButton>
        <span className="min-w-[4rem] text-center text-xs tabular-nums text-[#3c4043]">
          {zoom == null ? "Fit width" : `${zoom}%`}
        </span>
        <ToolButton label="Zoom in" onClick={() => stepZoom(1)}>
          <ZoomIn className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Fit to width" onClick={() => applyZoom(null)}>
          <Maximize className="h-4 w-4" />
        </ToolButton>
        <span className="ml-auto hidden whitespace-nowrap pl-2 text-[11px] text-[#5f6368] sm:block">
          Viewer only · use Print or Download
        </span>
      </div>

      <div className="flex min-h-0 flex-1">
        {showThumbs && numPages > 1 ? (
          <div
            ref={thumbsRef}
            className="w-[120px] shrink-0 space-y-2 overflow-y-auto border-r border-[#dadce0] bg-[#f1f3f4] p-2"
            style={{ scrollbarWidth: "thin", scrollbarGutter: "stable" }}
          >
            {thumbs}
          </div>
        ) : null}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="relative min-h-0 flex-1 overflow-auto bg-[#525659]"
        >
          {mode === "loading" ? (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-white/80">
              Loading document…
            </div>
          ) : (
            <div className="mx-auto flex w-max flex-col items-center gap-3 p-3">{pages}</div>
          )}
        </div>
      </div>
    </div>
  );
}
