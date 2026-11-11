import { useEffect, useRef, useState } from "react";
import { Camera, IdCard, ImageUp, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IdCardScanner, cameraScanAvailable } from "@/components/portal/id-card-scanner";

/** Longest edge kept for an ID photo, and the JPEG qualities tried to stay under the cap. */
const ID_MAX_EDGE = 1600;
const ID_MAX_BYTES = 1800 * 1024;
const JPEG_QUALITIES = [0.85, 0.72, 0.6];

type Side = "front" | "back";

/**
 * Every ID photo leaves the browser as a re-encoded JPEG: bounded size, and no EXIF metadata
 * (camera photos carry GPS location) is ever uploaded.
 */
async function canvasToIdJpeg(canvas: HTMLCanvasElement, side: Side): Promise<File | null> {
  for (const quality of JPEG_QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= ID_MAX_BYTES) return new File([blob], `${side}.jpg`, { type: "image/jpeg" });
  }
  return null;
}

async function normaliseUploadedPhoto(file: File, side: Side): Promise<File | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  const scale = Math.min(1, ID_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvasToIdJpeg(canvas, side);
}

function SideSlot({
  side,
  photo,
  onPhoto,
  onError,
  disabled,
}: {
  side: Side;
  photo: File | null;
  onPhoto: (file: File | null) => void;
  onError: (message: string) => void;
  disabled: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const canScan = cameraScanAvailable();

  useEffect(() => {
    if (!photo) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const normalised = await normaliseUploadedPhoto(file, side);
    if (!normalised) {
      onError(`That ${side} photo could not be read. Use a clear JPEG or PNG photo.`);
      return;
    }
    onPhoto(normalised);
  }

  async function handleScan(canvas: HTMLCanvasElement) {
    setScanning(false);
    const photo = await canvasToIdJpeg(canvas, side);
    if (!photo) {
      onError(`That ${side} photo could not be saved. Try again.`);
      return;
    }
    onPhoto(photo);
  }

  const label = side === "front" ? "Front of ID" : "Back of ID";
  return (
    <div className="rounded-xl border border-[#DDE5E0] bg-[#F6F9F7] p-3">
      <p className="text-sm font-semibold text-[#153D2B]">{label}</p>
      {previewUrl ? (
        <img src={previewUrl} alt={label} className="mt-2 aspect-8/5 w-full rounded-lg bg-white object-contain" />
      ) : (
        <div className="mt-2 flex aspect-8/5 w-full items-center justify-center rounded-lg border border-dashed border-[#C9D9CF] bg-white">
          <IdCard className="h-10 w-10 text-[#97ab96]" />
        </div>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png"
        className="sr-only"
        aria-label={`${label} photo`}
        onChange={(event) => {
          void handleFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <div className="mt-2 flex gap-2">
        {canScan ? (
          <Button type="button" className="h-10 flex-1" disabled={disabled} onClick={() => setScanning(true)}>
            {photo ? <RotateCcw className="mr-1.5 h-4 w-4" /> : <Camera className="mr-1.5 h-4 w-4" />}
            {photo ? "Scan again" : "Scan"}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="h-10 flex-1"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          aria-label={`Upload a photo of the ${label.toLowerCase()}`}
        >
          <ImageUp className="mr-1.5 h-4 w-4" />
          Upload
        </Button>
      </div>
      {scanning ? (
        <IdCardScanner
          sideLabel={label}
          onCapture={(canvas) => void handleScan(canvas)}
          onClose={() => setScanning(false)}
          onFallback={() => {
            setScanning(false);
            inputRef.current?.click();
          }}
        />
      ) : null}
    </div>
  );
}

export type IdDocumentUploadOutcome =
  | { ok: true; resubmission: boolean }
  | { ok: false; status: number; error: string };

export async function uploadIdDocuments(
  registrationToken: string,
  front: File,
  back: File,
): Promise<IdDocumentUploadOutcome> {
  const body = new FormData();
  body.append("front", front);
  body.append("back", back);
  try {
    const response = await fetch("/api/portal/registration/identity-documents", {
      method: "POST",
      headers: { "X-Registration-Token": registrationToken },
      body,
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string; resubmission?: boolean };
    if (!response.ok) {
      return { ok: false, status: response.status, error: data.error ?? "Your ID could not be uploaded. Try again." };
    }
    return { ok: true, resubmission: data.resubmission === true };
  } catch {
    return { ok: false, status: 0, error: "Your ID could not be uploaded. Check your connection and try again." };
  }
}

/** Front and back photo slots; the parent uploads once both are present. */
export function IdDocumentStep({
  busy,
  onSubmit,
  onError,
}: {
  busy: boolean;
  onSubmit: (front: File, back: File) => void;
  onError: (message: string) => void;
}) {
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <SideSlot side="front" photo={front} onPhoto={setFront} onError={onError} disabled={busy} />
        <SideSlot side="back" photo={back} onPhoto={setBack} onError={onError} disabled={busy} />
      </div>
      <p className="text-xs text-[#64706A]">
        Use a valid government-issued ID. Scan fits the card inside a frame and keeps only the card. Make sure all
        text is readable and nothing is covered. ACE Medical
        Records reviews it once; after approval the photos are deleted and only the review result is kept.
      </p>
      <Button type="button" className="h-12 w-full" disabled={!front || !back || busy} onClick={() => front && back && onSubmit(front, back)}>
        {busy ? "Uploading…" : "Upload ID"}
      </Button>
    </div>
  );
}
