import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { getPortalResultDownloadUrl, type PortalResult } from "@workspace/api-client-react";
import { format } from "date-fns";
import { EyeOff, FileWarning, Loader2, X, ZoomIn, ZoomOut } from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  beginPortalResultDownload,
  closePortalResult,
  endPortalResultDownload,
  hasPortalResultGrant,
  portalResultGrantRef,
  usePortalResultGrants,
} from "@/lib/portal-results-access";
import { loadPdfjs } from "@/components/staff/pdf-viewer";

export type ResultViewerState = {
  resultId: number;
  url: string;
  fileType: string;
  fileName: string;
  title?: string;
  meta?: string;
  /** Start of the unlock grant id, burned into the watermark and shown in Identity review. */
  grantRef: string;
};

export function viewerStateFor(
  result: Pick<PortalResult, "id" | "fileType" | "originalFileName">,
  url: string,
  meta?: string,
): ResultViewerState {
  return {
    resultId: result.id,
    url,
    fileType: result.fileType,
    fileName: result.originalFileName,
    title: result.originalFileName,
    meta,
    grantRef: portalResultGrantRef(result.id),
  };
}

/**
 * Closes an open document once its grant ends (Close, expiry, idle re-lock, server refusal) and
 * hands the result id back so the page asks for the access code and the photo again.
 */
export function useCloseViewerWhenGrantEnds(
  viewer: ResultViewerState | null,
  close: () => void,
  onLocked: (resultId: number) => void,
): void {
  const grantsVersion = usePortalResultGrants();
  useEffect(() => {
    if (viewer && !hasPortalResultGrant(viewer.resultId)) {
      close();
      onLocked(viewer.resultId);
    }
  }, [grantsVersion, viewer, close, onLocked]);
}

const MAX_PIXEL_RATIO = 2.5;
const ZOOM_STEPS = [100, 125, 150, 200, 300];

/**
 * Burned into the pixels of every page, so a screenshot or a photo of the screen still says
 * whose record it is, when it was opened, and which unlock (Ref) it came from.
 */
function drawWatermark(context: CanvasRenderingContext2D, width: number, height: number, text: string): void {
  const fontSize = Math.max(12, Math.round(width / 34));
  context.save();
  context.font = `600 ${fontSize}px system-ui, sans-serif`;
  context.fillStyle = "rgba(162, 15, 47, 0.13)";
  context.translate(width / 2, height / 2);
  context.rotate(-Math.PI / 6);
  const step = context.measureText(text).width + fontSize * 4;
  const diagonal = Math.hypot(width, height);
  for (let y = -diagonal / 2; y < diagonal / 2; y += fontSize * 6) {
    for (let x = -diagonal / 2 - ((y / (fontSize * 6)) % 2) * (step / 2); x < diagonal / 2; x += step) {
      context.fillText(text, x, y);
    }
  }
  context.restore();

  const band = Math.round(fontSize * 1.9);
  context.save();
  context.fillStyle = "rgba(11, 26, 20, 0.72)";
  context.fillRect(0, height - band, width, band);
  context.font = `600 ${Math.round(fontSize * 0.85)}px system-ui, sans-serif`;
  context.fillStyle = "#ffffff";
  context.textBaseline = "middle";
  context.fillText(text, fontSize * 0.6, height - band / 2, width - fontSize * 1.2);
  context.restore();
}

function PdfPage({
  doc,
  pageNumber,
  width,
  watermark,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  watermark: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    void doc.getPage(pageNumber).then((page) => {
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      const base = page.getViewport({ scale: 1 });
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      const viewport = page.getViewport({ scale: (width / base.width) * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
      const context = canvas.getContext("2d");
      if (!context) return;
      const render = page.render({ canvasContext: context, viewport });
      task = render;
      void render.promise
        .then(() => {
          if (!cancelled) drawWatermark(context, canvas.width, canvas.height, watermark);
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNumber, width, watermark]);
  return <canvas ref={canvasRef} className="mx-auto block rounded-md bg-white shadow-2xl" draggable={false} />;
}

function ImagePage({ image, width, watermark }: { image: ImageBitmap; width: number; watermark: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    const cssHeight = (image.height / image.width) * width;
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(cssHeight * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${Math.floor(cssHeight)}px`;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    drawWatermark(context, canvas.width, canvas.height, watermark);
  }, [image, width, watermark]);
  return <canvas ref={canvasRef} className="mx-auto block rounded-md bg-white shadow-2xl" draggable={false} />;
}

type Loaded = { kind: "pdf"; doc: PDFDocumentProxy } | { kind: "image"; image: ImageBitmap };

/**
 * Full-screen, view-only document. The bytes are fetched once (the server ends the unlock as it
 * serves them) and drawn by the app, so there is no browser PDF viewer, no Open, no Save, and no
 * link to hand to another app. The only way out is Close (or Back), which locks the document:
 * opening it again needs the access code and a new photo.
 *
 * A web page cannot stop the operating system from taking a screenshot. Instead every page carries
 * a watermark naming the patient, the time and the unlock reference, the document is hidden while
 * the app is in the background, and printing, long-press and right-click are blocked.
 */
export function ResultFileViewer({ viewer }: { viewer: ResultViewerState }) {
  const { portalAuth } = useAuth();
  const rootRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const fetchRef = useRef<Promise<Response> | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [shielded, setShielded] = useState(false);
  const [openedAt] = useState(() => new Date());

  const patient = portalAuth.patient;
  const watermark = [
    patient ? `${patient.firstName} ${patient.lastName}`.trim() : "",
    patient?.patientHisId ? `HIS ${patient.patientHisId}` : "",
    format(openedAt, "dd MMM yyyy HH:mm"),
    viewer.grantRef ? `Ref ${viewer.grantRef}` : "",
    "ACE Medical Center Cebu · Confidential",
  ]
    .filter(Boolean)
    .join("  ·  ");

  function close() {
    closePortalResult(viewer.resultId);
  }

  useEffect(() => {
    fetchRef.current ??= fetch(viewer.url, { cache: "no-store" });
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchRef.current!;
        if (!res.ok) {
          if (!cancelled) setError("Your access to this document has ended. Enter the access code again to open it.");
          return;
        }
        const bytes = await res.clone().arrayBuffer();
        if (viewer.fileType === "pdf") {
          const pdfjs = await loadPdfjs();
          const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
          if (cancelled) return;
          setLoaded({ kind: "pdf", doc });
          setPageCount(doc.numPages);
        } else {
          const image = await createImageBitmap(new Blob([bytes]));
          if (cancelled) return;
          setLoaded({ kind: "image", image });
          setPageCount(1);
        }
      } catch {
        if (!cancelled) setError("This document could not be displayed. Close it and try again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewer.url, viewer.fileType]);

  useEffect(() => {
    const element = pagesRef.current;
    if (!element) return;
    const update = () => setContainerWidth(Math.max(240, Math.min(element.clientWidth - 24, 1100)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    void rootRef.current?.requestFullscreen?.().catch(() => undefined);
    window.history.pushState({ aceSecureViewer: viewer.resultId }, "");
    const onBack = () => closePortalResult(viewer.resultId);
    const hide = () => setShielded(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hide();
    };
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === "printscreen" || ((event.ctrlKey || event.metaKey) && (key === "p" || key === "s"))) {
        event.preventDefault();
        hide();
      }
    };
    window.addEventListener("popstate", onBack);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keydown", onKey, { capture: true });
    return () => {
      window.removeEventListener("popstate", onBack);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keydown", onKey, { capture: true });
      if (window.history.state?.aceSecureViewer === viewer.resultId) window.history.back();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [viewer.resultId]);

  const pageWidth = Math.round((containerWidth * zoom) / 100);

  return (
    <div
      ref={rootRef}
      data-secure-viewer=""
      className="fixed inset-0 z-50 flex select-none flex-col bg-[#0B1A14] [-webkit-touch-callout:none] print:hidden"
      role="dialog"
      aria-modal="true"
      aria-label={viewer.title ?? viewer.fileName}
      onContextMenu={(event) => event.preventDefault()}
      onDragStart={(event) => event.preventDefault()}
    >
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2.5 sm:px-4">
        <div className="min-w-0 text-white">
          <p className="truncate text-sm font-medium">{viewer.title ?? viewer.fileName}</p>
          <p className="truncate text-xs text-white/60">
            {viewer.meta ? `${viewer.meta} · ` : ""}View only
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => ZOOM_STEPS[Math.max(0, ZOOM_STEPS.indexOf(z) - 1)] ?? 100)}
            className="rounded-lg bg-white/10 p-2 text-white/80 hover:bg-white/20 disabled:opacity-40"
            disabled={zoom === ZOOM_STEPS[0]}
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS.indexOf(z) + 1)] ?? 100)}
            className="rounded-lg bg-white/10 p-2 text-white/80 hover:bg-white/20 disabled:opacity-40"
            disabled={zoom === ZOOM_STEPS[ZOOM_STEPS.length - 1]}
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={close}
            className="ml-1 inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-[#0B1A14] hover:bg-white/90"
          >
            <X className="h-4 w-4" /> Close
          </button>
        </div>
      </div>

      <div ref={pagesRef} className="relative min-h-0 flex-1 overflow-auto px-3 py-4">
        {error ? (
          <div className="mx-auto mt-10 max-w-md rounded-2xl bg-white px-6 py-8 text-center">
            <FileWarning className="mx-auto h-10 w-10 text-[#A20F2F]" />
            <p className="mt-3 text-sm text-[#17221D]">{error}</p>
          </div>
        ) : !loaded || containerWidth === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-white/80">
            <Loader2 className="h-5 w-5 animate-spin" /> Opening your document…
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4" style={{ minWidth: pageWidth }}>
            {loaded.kind === "pdf"
              ? Array.from({ length: pageCount }, (_, i) => (
                  <PdfPage key={i} doc={loaded.doc} pageNumber={i + 1} width={pageWidth} watermark={watermark} />
                ))
              : <ImagePage image={loaded.image} width={pageWidth} watermark={watermark} />}
          </div>
        )}

        {shielded ? (
          <button
            type="button"
            onClick={() => setShielded(false)}
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0B1A14] text-white"
          >
            <EyeOff className="h-8 w-8 text-white/70" />
            <span className="text-sm font-semibold">Document hidden for your privacy</span>
            <span className="text-xs text-white/60">Tap to show it again</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Opens the viewer with a fresh, single-use file URL for the held grant. */
export function ResultViewButton({
  result,
  onView,
  onError,
  className,
  children,
}: {
  result: Pick<PortalResult, "id" | "originalFileName" | "fileType">;
  onView: (viewer: ResultViewerState) => void;
  onError: (err: unknown) => void;
  className?: string;
  children?: ReactNode;
}) {
  const [opening, setOpening] = useState(false);

  async function handleClick() {
    setOpening(true);
    beginPortalResultDownload(result.id);
    try {
      const data = await getPortalResultDownloadUrl(result.id);
      if (!data?.url) throw new Error("Document URL unavailable");
      onView(viewerStateFor(result, data.url));
    } catch (err) {
      onError(err);
    } finally {
      endPortalResultDownload();
      setOpening(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={opening}
      className={
        className ??
        "inline-flex rounded-md bg-[hsl(var(--pt-green))] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[hsl(var(--pt-rail))] disabled:opacity-70"
      }
    >
      {opening ? "Opening…" : (children ?? "View")}
    </button>
  );
}

export function ResultDocumentLoadingOverlay({ message }: { message?: string }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex items-center gap-3 rounded-2xl bg-white px-5 py-4 shadow-xl">
        <Loader2 className="h-5 w-5 animate-spin text-[#07864B]" />
        <p className="text-sm font-semibold text-[#101D3A]">{message ?? "Opening your document…"}</p>
      </div>
    </div>
  );
}
