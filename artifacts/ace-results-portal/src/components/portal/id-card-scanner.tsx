import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Camera, Check, Loader2, RotateCcw, X, Zap, ZapOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ID_CARD_RATIO, frameToVideoRect, idCardFrame, type Rect } from "@/lib/id-card-frame";

type Failure = "insecure" | "unsupported" | "denied" | "no_camera" | "camera_error";

const FAILURE_MESSAGES: Record<Failure, string> = {
  insecure: "The camera only works on a secure (https) connection.",
  unsupported: "This browser cannot use the camera.",
  denied: "Camera access was not allowed. You can allow it in your browser settings, or upload a photo instead.",
  no_camera: "No camera was found on this device.",
  camera_error: "The camera could not be started.",
};

export function cameraScanAvailable(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);
}

function failureFor(err: unknown): Failure {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "no_camera";
  return "camera_error";
}

function Corner({ className }: { className: string }) {
  return <span className={`absolute h-7 w-7 border-white ${className}`} aria-hidden />;
}

/**
 * Full-screen camera with an ID-shaped frame. The photo kept is only what is inside the frame.
 * onCapture receives the cropped canvas; onFallback switches to the file picker.
 */
export function IdCardScanner({
  sideLabel,
  onCapture,
  onClose,
  onFallback,
}: {
  sideLabel: string;
  onCapture: (canvas: HTMLCanvasElement) => void;
  onClose: () => void;
  onFallback: () => void;
}) {
  const viewRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [frame, setFrame] = useState<Rect | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [starting, setStarting] = useState(true);
  const [still, setStill] = useState<HTMLCanvasElement | null>(null);
  const [stillUrl, setStillUrl] = useState<string | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const startCamera = useCallback(async () => {
    setFailure(null);
    setStarting(true);
    if (!window.isSecureContext) {
      setFailure("insecure");
      setStarting(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setFailure("unsupported");
      setStarting(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
      setTorch(capabilities?.torch ? false : null);
    } catch (err) {
      setFailure(failureFor(err));
    } finally {
      setStarting(false);
    }
  }, []);

  useEffect(() => {
    void startCamera();
    return stopCamera;
  }, [startCamera, stopCamera]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      stopCamera();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, stopCamera]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const update = () => setFrame(idCardFrame({ width: view.clientWidth, height: view.clientHeight }));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(view);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!still) {
      setStillUrl(null);
      return;
    }
    setStillUrl(still.toDataURL("image/jpeg", 0.9));
  }, [still]);

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  }

  function capture() {
    const video = videoRef.current;
    const view = viewRef.current;
    if (!video || !view || !frame || !video.videoWidth) return;
    const source = frameToVideoRect(
      frame,
      { width: view.clientWidth, height: view.clientHeight },
      { width: video.videoWidth, height: video.videoHeight },
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(Math.min(1600, source.width));
    canvas.height = Math.round(canvas.width / ID_CARD_RATIO);
    canvas.getContext("2d")?.drawImage(video, source.x, source.y, source.width, source.height, 0, 0, canvas.width, canvas.height);
    setStill(canvas);
  }

  function close() {
    stopCamera();
    onClose();
  }

  return createPortal(
    <div
      data-id-scanner=""
      className="pointer-events-auto fixed inset-0 z-[1300] flex flex-col bg-black text-white"
      role="dialog"
      aria-modal="true"
      aria-label={`Scan ${sideLabel}`}
    >
      <div className="flex items-center justify-between px-4 py-3">
        <button type="button" onClick={close} className="rounded-full p-2 hover:bg-white/10" aria-label="Close camera">
          <X className="h-5 w-5" />
        </button>
        <p className="text-sm font-semibold">{sideLabel}</p>
        {torch !== null && !still ? (
          <button
            type="button"
            onClick={() => void toggleTorch()}
            className={`rounded-full p-2 hover:bg-white/10 ${torch ? "text-amber-300" : ""}`}
            aria-label={torch ? "Turn light off" : "Turn light on"}
          >
            {torch ? <Zap className="h-5 w-5" /> : <ZapOff className="h-5 w-5" />}
          </button>
        ) : (
          <span className="h-9 w-9" />
        )}
      </div>

      <div ref={viewRef} className="relative min-h-0 flex-1 overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 h-full w-full object-cover ${still ? "invisible" : ""}`}
        />
        {frame ? (
          <>
            <p
              className="absolute inset-x-6 text-center text-sm text-white/90"
              style={{ top: Math.max(8, frame.y - 56) }}
            >
              {still
                ? "Check that every word on the card is sharp and readable."
                : "Position your ID inside the frame. Make sure it is clear and fills the frame."}
            </p>
            <div
              className="absolute rounded-xl shadow-[0_0_0_9999px_rgba(0,0,0,0.6)]"
              style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
            >
              {stillUrl ? <img src={stillUrl} alt={`${sideLabel} as captured`} className="h-full w-full rounded-xl object-cover" /> : null}
              <Corner className="-left-1 -top-1 rounded-tl-xl border-l-4 border-t-4" />
              <Corner className="-right-1 -top-1 rounded-tr-xl border-r-4 border-t-4" />
              <Corner className="-bottom-1 -left-1 rounded-bl-xl border-b-4 border-l-4" />
              <Corner className="-bottom-1 -right-1 rounded-br-xl border-b-4 border-r-4" />
            </div>
          </>
        ) : null}

        {starting ? (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm">
            <Loader2 className="h-5 w-5 animate-spin" /> Starting the camera…
          </div>
        ) : null}

        {failure ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black/85 p-6">
            <div className="max-w-sm space-y-4 text-center">
              <p className="text-sm">{FAILURE_MESSAGES[failure]}</p>
              <div className="flex flex-col gap-2">
                <Button type="button" onClick={onFallback}>
                  Upload a photo instead
                </Button>
                {failure === "camera_error" ? (
                  <Button type="button" variant="outline" className="text-[#17221D]" onClick={() => void startCamera()}>
                    Try the camera again
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-center gap-6 px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4">
        {still ? (
          <>
            <Button type="button" variant="outline" className="h-12 flex-1 bg-transparent text-white hover:bg-white/10 hover:text-white" onClick={() => setStill(null)}>
              <RotateCcw className="mr-1.5 h-4 w-4" /> Retake
            </Button>
            <Button
              type="button"
              className="h-12 flex-1"
              onClick={() => {
                stopCamera();
                onCapture(still);
              }}
            >
              <Check className="mr-1.5 h-4 w-4" /> Use photo
            </Button>
          </>
        ) : (
          <button
            type="button"
            onClick={capture}
            disabled={starting || failure !== null}
            className="flex h-18 w-18 items-center justify-center rounded-full border-4 border-white/80 bg-[#2F7D4A] shadow-lg transition active:scale-95 disabled:opacity-40"
            aria-label="Take photo"
          >
            <Camera className="h-7 w-7" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** For a modal that hosts the scanner: taps inside the scanner are not "outside" the modal. */
export function isInsideIdScanner(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-id-scanner]") !== null;
}

/** For a modal that hosts the scanner: Escape closes the scanner, not the modal. */
export function idScannerOpen(): boolean {
  return document.querySelector("[data-id-scanner]") !== null;
}
