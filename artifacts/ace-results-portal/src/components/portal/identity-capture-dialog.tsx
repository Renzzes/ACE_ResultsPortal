import { useEffect, useRef, useState } from "react";
import { Camera, Loader2, RotateCcw, ShieldCheck } from "lucide-react";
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
  type IdentityCaptureDeclineReason,
} from "@/lib/portal-results-access";

/** Longest edge of the stored photo, and the JPEG quality steps tried to stay under the cap. */
const PHOTO_MAX_EDGE = 640;
const PHOTO_MAX_BYTES = 400 * 1024;
const JPEG_QUALITIES = [0.72, 0.55, 0.4];

type Phase = "explain" | "starting" | "preview" | "review" | "uploading" | "unavailable";

const UNAVAILABLE_MESSAGES: Record<Exclude<IdentityCaptureDeclineReason, "user_declined">, string> = {
  insecure_context: "The camera only works on a secure (https) connection, so no photo can be taken here.",
  unsupported: "This browser cannot use a camera.",
  permission_denied: "Camera access was not allowed. You can allow it in your browser settings next time.",
  no_camera: "No camera was found on this device.",
  camera_error: "The camera could not be started.",
  upload_failed: "The photo could not be saved.",
};

function cameraFailureReason(err: unknown): IdentityCaptureDeclineReason {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "permission_denied";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return "no_camera";
  return "camera_error";
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

async function photoFromVideo(video: HTMLVideoElement): Promise<Blob | null> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return null;
  const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of JPEG_QUALITIES) {
    const blob = await canvasToJpeg(canvas, quality);
    if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
  }
  return null;
}

/**
 * Asks for a photo of whoever is opening the result, once per unlock. Every path ends in
 * onDone(): declining, a missing camera or a failed upload is recorded and the result opens.
 */
export function IdentityCaptureDialog({
  resultId,
  documentTitle,
  onDone,
}: {
  resultId: number;
  documentTitle: string | null;
  onDone: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("explain");
  const [failure, setFailure] = useState<Exclude<IdentityCaptureDeclineReason, "user_declined"> | null>(null);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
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

  function finishWithout(reason: IdentityCaptureDeclineReason) {
    finishedRef.current = true;
    stopCamera();
    void declineIdentityCapture(resultId, reason);
    onDone();
  }

  function handleOpenChange(open: boolean) {
    if (open || phase === "uploading") return;
    finishWithout(failure ?? "user_declined");
  }

  function showUnavailable(reason: Exclude<IdentityCaptureDeclineReason, "user_declined">) {
    stopCamera();
    setFailure(reason);
    setPhase("unavailable");
  }

  async function startCamera() {
    if (!window.isSecureContext) {
      showUnavailable("insecure_context");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showUnavailable("unsupported");
      return;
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
      showUnavailable(cameraFailureReason(err) as Exclude<IdentityCaptureDeclineReason, "user_declined">);
    }
  }

  async function takePhoto() {
    const blob = videoRef.current ? await photoFromVideo(videoRef.current) : null;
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
    if (await submitIdentityCapture(resultId, photo)) {
      finishedRef.current = true;
      onDone();
      return;
    }
    showUnavailable("upload_failed");
  }

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="w-[calc(100%-1.5rem)] max-w-md sm:rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-[#17221D]">
            <ShieldCheck className="h-5 w-5 text-[#2F7D4A]" />
            Photo for your security record
          </DialogTitle>
          <DialogDescription>
            {documentTitle ? `Before “${documentTitle}” opens: ` : ""}
            ACE Medical Center Cebu keeps a photo of who opens each result, with the time and the
            device it was opened from. It is not used for face recognition. You can skip this —
            your result will still open.
          </DialogDescription>
        </DialogHeader>

        {phase === "starting" ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-[#64706A]">
            <Loader2 className="h-5 w-5 animate-spin" /> Starting the camera…
          </div>
        ) : null}

        {phase === "preview" ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="aspect-4/3 w-full rounded-xl bg-black object-cover"
            aria-label="Camera preview"
          />
        ) : null}

        {(phase === "review" || phase === "uploading") && photoUrl ? (
          <img src={photoUrl} alt="Photo to be saved" className="aspect-4/3 w-full rounded-xl bg-black object-cover" />
        ) : null}

        {phase === "unavailable" && failure ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950" role="status">
            {UNAVAILABLE_MESSAGES[failure]} Your result will open without a photo, and the reason is noted
            in your security record.
          </p>
        ) : null}

        <DialogFooter className="gap-2 sm:gap-2">
          {phase === "explain" ? (
            <>
              <Button type="button" variant="outline" onClick={() => finishWithout("user_declined")}>
                Skip and open my result
              </Button>
              <Button type="button" onClick={() => void startCamera()}>
                <Camera className="mr-1.5 h-4 w-4" /> Take photo
              </Button>
            </>
          ) : null}
          {phase === "preview" ? (
            <>
              <Button type="button" variant="outline" onClick={() => finishWithout("user_declined")}>
                Skip
              </Button>
              <Button type="button" onClick={() => void takePhoto()}>
                <Camera className="mr-1.5 h-4 w-4" /> Capture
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
            <Button type="button" onClick={() => finishWithout(failure)}>
              Continue to my result
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
