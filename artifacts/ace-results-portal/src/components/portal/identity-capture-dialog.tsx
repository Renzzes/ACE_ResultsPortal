import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { Camera, Loader2, MapPin, RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  declineIdentityCapture,
  submitIdentityCapture,
  type CaptureLocationTag,
  type IdentityCaptureDeclineReason,
} from "@/lib/portal-results-access";

/** Longest edge of the stored photo, and the JPEG quality steps tried to stay under the cap. */
const PHOTO_MAX_EDGE = 640;
const PHOTO_MAX_BYTES = 400 * 1024;
const JPEG_QUALITIES = [0.72, 0.55, 0.4];
/** How long the location may take; the photo is never held back longer than this. */
const LOCATION_TIMEOUT_MS = 10_000;

type Phase = "explain" | "starting" | "preview" | "review" | "uploading" | "unavailable";
type Failure = Exclude<IdentityCaptureDeclineReason, "user_declined">;

const UNAVAILABLE_MESSAGES: Record<Failure, string> = {
  insecure_context: "The camera only works on a secure (https) connection, so no photo can be taken here.",
  unsupported: "This browser cannot use a camera.",
  permission_denied: "Camera access was not allowed. Allow the camera for this site in your browser settings, then try again.",
  no_camera: "No camera was found on this device.",
  camera_error: "The camera could not be started.",
  upload_failed: "The photo could not be saved.",
};

const LOCATION_LABELS: Record<Exclude<CaptureLocationTag["status"], "captured">, string> = {
  denied: "Location not shared (permission denied)",
  unavailable: "Location unavailable on this device",
  timeout: "Location could not be found in time",
  unsupported: "This browser cannot share a location",
};

const RETRYABLE: ReadonlySet<Failure> = new Set(["permission_denied", "camera_error", "upload_failed"]);

function cameraFailureReason(err: unknown): Failure {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "permission_denied";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return "no_camera";
  return "camera_error";
}

/**
 * The device's own report of where it is. Never rejects; a refusal is recorded as such. The
 * browser's own timeout only starts once the permission prompt is answered, so a separate
 * deadline covers a prompt the patient never answers.
 */
function readLocation(): Promise<CaptureLocationTag> {
  if (!("geolocation" in navigator)) return Promise.resolve({ status: "unsupported" });
  return new Promise((resolve) => {
    window.setTimeout(() => resolve({ status: "timeout" }), LOCATION_TIMEOUT_MS + 2_000);
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          status: "captured",
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          at: new Date(position.timestamp).toISOString(),
        }),
      (error) =>
        resolve({
          status: error.code === error.PERMISSION_DENIED ? "denied" : error.code === error.TIMEOUT ? "timeout" : "unavailable",
        }),
      { enableHighAccuracy: true, timeout: LOCATION_TIMEOUT_MS, maximumAge: 60_000 },
    );
  });
}

export function locationStampLine(location: CaptureLocationTag): string {
  if (location.status !== "captured") return LOCATION_LABELS[location.status];
  return `Lat ${location.latitude.toFixed(6)}  Long ${location.longitude.toFixed(6)}  ±${Math.round(location.accuracy)} m`;
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

/**
 * The stored photo, with a stamp band below it in the style of a GPS camera: when it was taken,
 * where the device said it was, and the document being opened. Drawn below the picture so it
 * never covers the face.
 */
async function stampedPhoto(
  video: HTMLVideoElement,
  location: CaptureLocationTag,
  documentTitle: string | null,
): Promise<Blob | null> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return null;
  const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(width, height));
  const photoWidth = Math.round(width * scale);
  const photoHeight = Math.round(height * scale);
  const fontSize = Math.max(12, Math.round(photoWidth / 36));
  const lines = [
    "ACE Results Portal · result opened",
    format(new Date(), "EEE, dd MMM yyyy  HH:mm:ss xxx"),
    locationStampLine(location),
    ...(documentTitle ? [documentTitle] : []),
  ];
  const bandHeight = Math.round(fontSize * 1.5 * lines.length + fontSize);

  const canvas = document.createElement("canvas");
  canvas.width = photoWidth;
  canvas.height = photoHeight + bandHeight;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(video, 0, 0, photoWidth, photoHeight);
  context.fillStyle = "#0B1A14";
  context.fillRect(0, photoHeight, photoWidth, bandHeight);
  context.fillStyle = "#ffffff";
  context.textBaseline = "top";
  lines.forEach((line, index) => {
    context.font = `${index === 0 ? 700 : 500} ${fontSize}px system-ui, sans-serif`;
    context.fillText(line, fontSize * 0.7, photoHeight + fontSize * 0.5 + index * fontSize * 1.5, photoWidth - fontSize * 1.4);
  });

  for (const quality of JPEG_QUALITIES) {
    const blob = await canvasToJpeg(canvas, quality);
    if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
  }
  return null;
}

/**
 * Oval face guide over the live camera, in the style of a selfie check: the outside is dimmed,
 * the ring and a scan line move, and a few marks show where eyes, nose and mouth should sit.
 * It is an alignment aid only — nothing here detects or recognises a face.
 */
function FaceGuide() {
  const points: Array<[number, number]> = [
    [38, 40], [62, 40], [50, 52], [41, 64], [59, 64], [50, 66], [30, 50], [70, 50],
  ];
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
      <defs>
        <mask id="ace-face-oval">
          <rect width="100" height="100" fill="white" />
          <ellipse cx="50" cy="48" rx="30" ry="38" fill="black" />
        </mask>
        <clipPath id="ace-face-clip">
          <ellipse cx="50" cy="48" rx="30" ry="38" />
        </clipPath>
      </defs>
      <rect width="100" height="100" fill="rgba(11,26,20,0.62)" mask="url(#ace-face-oval)" />
      <ellipse cx="50" cy="48" rx="30" ry="38" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="0.8" />
      <ellipse
        className="ace-face-ring"
        cx="50"
        cy="48"
        rx="30"
        ry="38"
        fill="none"
        stroke="#4ADE80"
        strokeWidth="1.1"
        strokeDasharray="18 12"
        strokeLinecap="round"
      />
      <g clipPath="url(#ace-face-clip)">
        <rect className="ace-face-scan-line" x="18" y="48" width="64" height="1.2" fill="#4ADE80" opacity="0.9" />
        <g stroke="rgba(74,222,128,0.45)" strokeWidth="0.35" fill="none">
          <path d="M38 40 L50 52 L62 40 M41 64 L50 66 L59 64 M30 50 L38 40 M70 50 L62 40 M30 50 L41 64 M70 50 L59 64 M50 52 L50 66" />
        </g>
        {points.map(([cx, cy], index) => (
          <circle
            key={`${cx}-${cy}`}
            className="ace-face-point"
            style={{ animationDelay: `${index * 0.15}s` }}
            cx={cx}
            cy={cy}
            r="1.1"
            fill="#4ADE80"
          />
        ))}
      </g>
    </svg>
  );
}

/**
 * The photo of whoever is opening the result, required before the document opens. Leaving
 * without one records why (declined, no camera, upload failed) and keeps the document closed.
 * The device location is asked for at the same time; refusing it does not block the photo.
 */
export function IdentityCaptureDialog({
  resultId,
  documentTitle,
  onDone,
}: {
  resultId: number;
  documentTitle: string | null;
  onDone: (captured: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>("explain");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [location, setLocation] = useState<CaptureLocationTag | null>(null);
  const [capturing, setCapturing] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const locationRef = useRef<Promise<CaptureLocationTag> | null>(null);
  const finishedRef = useRef(false);

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  useEffect(() => {
    finishedRef.current = false;
    return () => {
      finishedRef.current = true;
      stopCamera();
    };
  }, []);

  useEffect(() => {
    if (!photo) {
      setPhotoUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  useEffect(() => {
    if (phase === "preview" && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [phase]);

  function leaveWithoutPhoto(reason: IdentityCaptureDeclineReason) {
    finishedRef.current = true;
    stopCamera();
    void declineIdentityCapture(resultId, reason);
    onDone(false);
  }

  function handleOpenChange(open: boolean) {
    if (open || phase === "uploading") return;
    leaveWithoutPhoto(failure ?? "user_declined");
  }

  function showUnavailable(reason: Failure) {
    stopCamera();
    setFailure(reason);
    setPhase("unavailable");
  }

  async function startCamera() {
    setFailure(null);
    if (!window.isSecureContext) {
      showUnavailable("insecure_context");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showUnavailable("unsupported");
      return;
    }
    if (!locationRef.current) {
      locationRef.current = readLocation();
      void locationRef.current.then((tag) => {
        if (!finishedRef.current) setLocation(tag);
      });
    }
    setPhase("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      if (finishedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setPhase("preview");
    } catch (err) {
      if (finishedRef.current) return;
      showUnavailable(cameraFailureReason(err));
    }
  }

  async function takePhoto() {
    const video = videoRef.current;
    if (!video) return;
    setCapturing(true);
    const tag = await (locationRef.current ?? Promise.resolve<CaptureLocationTag>({ status: "unsupported" }));
    setLocation(tag);
    const blob = await stampedPhoto(video, tag, documentTitle);
    setCapturing(false);
    if (!blob) {
      showUnavailable("camera_error");
      return;
    }
    stopCamera();
    setPhoto(blob);
    setPhase("review");
  }

  async function usePhoto() {
    if (!photo) return;
    setPhase("uploading");
    if (await submitIdentityCapture(resultId, photo, location ?? { status: "unsupported" })) {
      finishedRef.current = true;
      onDone(true);
      return;
    }
    setFailure("upload_failed");
    setPhase("unavailable");
  }

  function retry() {
    if (failure === "upload_failed" && photo) {
      void usePhoto();
      return;
    }
    void startCamera();
  }

  const locationNote =
    location == null ? "Finding your location…" : location.status === "captured" ? "Location tagged" : LOCATION_LABELS[location.status];

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="w-[calc(100%-1.5rem)] max-w-md sm:rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-[#17221D]">
            <ShieldCheck className="h-5 w-5 text-[#2F7D4A]" />
            Take a selfie
          </DialogTitle>
          <DialogDescription>
            {documentTitle ? `To open “${documentTitle}”, ` : "To open this result, "}
            take a photo of yourself. ACE Medical Center Cebu keeps it with the time, the device and its location, to
            protect your medical records. It is not used for face recognition.
          </DialogDescription>
        </DialogHeader>

        {phase === "starting" ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-[#64706A]">
            <Loader2 className="h-5 w-5 animate-spin" /> Starting the camera…
          </div>
        ) : null}

        {phase === "preview" ? (
          <div className="space-y-2">
            <div className="relative mx-auto aspect-3/4 w-full max-w-xs overflow-hidden rounded-3xl bg-black">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="absolute inset-0 h-full w-full -scale-x-100 object-cover"
                aria-label="Camera preview"
              />
              <FaceGuide />
              {capturing ? <div className="absolute inset-0 animate-pulse bg-white/70" aria-hidden /> : null}
              <p className="absolute inset-x-3 bottom-3 rounded-full bg-black/55 px-3 py-1.5 text-center text-xs font-medium text-white">
                {capturing ? "Hold still…" : "Place your face inside the oval and look at the camera"}
              </p>
            </div>
            <p className="flex items-center justify-center gap-1.5 text-xs text-[#64706A]">
              <MapPin className="h-3.5 w-3.5" /> {locationNote}
            </p>
          </div>
        ) : null}

        {(phase === "review" || phase === "uploading") && photoUrl ? (
          <img src={photoUrl} alt="Photo to be saved" className="mx-auto w-full max-w-xs rounded-2xl bg-black object-contain" />
        ) : null}

        {phase === "unavailable" && failure ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950" role="status">
            {UNAVAILABLE_MESSAGES[failure]} A photo is required to open results online. You can use a phone with a
            camera, or visit ACE Medical Records for a copy.
          </p>
        ) : null}

        <DialogFooter className="gap-2 sm:gap-2">
          {phase === "explain" ? (
            <>
              <Button type="button" variant="outline" onClick={() => leaveWithoutPhoto("user_declined")}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void startCamera()}>
                <Camera className="mr-1.5 h-4 w-4" /> Take photo
              </Button>
            </>
          ) : null}
          {phase === "preview" ? (
            <>
              <Button type="button" variant="outline" disabled={capturing} onClick={() => leaveWithoutPhoto("user_declined")}>
                Cancel
              </Button>
              <Button type="button" disabled={capturing} onClick={() => void takePhoto()}>
                {capturing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Camera className="mr-1.5 h-4 w-4" />}
                Capture
              </Button>
            </>
          ) : null}
          {phase === "review" ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPhoto(null);
                  void startCamera();
                }}
              >
                <RotateCcw className="mr-1.5 h-4 w-4" /> Retake
              </Button>
              <Button type="button" onClick={() => void usePhoto()}>
                Use this photo
              </Button>
            </>
          ) : null}
          {phase === "uploading" ? (
            <Button type="button" disabled>
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Saving…
            </Button>
          ) : null}
          {phase === "unavailable" && failure ? (
            <>
              <Button type="button" variant="outline" onClick={() => leaveWithoutPhoto(failure)}>
                Close
              </Button>
              {RETRYABLE.has(failure) ? (
                <Button type="button" onClick={retry}>
                  <RotateCcw className="mr-1.5 h-4 w-4" /> Try again
                </Button>
              ) : null}
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
