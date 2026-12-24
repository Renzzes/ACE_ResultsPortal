import { useEffect, useState } from "react";

const EVENT = "ace-doctor-photo";

function storageKey(userId: number | string) {
  return `ace_doctor_photo_${userId}`;
}

export function readDoctorPhoto(userId?: number | string | null) {
  if (userId == null) return null;
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

export function useDoctorPhoto(userId?: number | string | null) {
  const [photo, setPhoto] = useState<string | null>(() => readDoctorPhoto(userId));

  useEffect(() => {
    setPhoto(readDoctorPhoto(userId));
    const sync = () => setPhoto(readDoctorPhoto(userId));
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [userId]);

  const savePhoto = async (file: File) => {
    const dataUrl = await fileToPhotoDataUrl(file);
    if (userId == null) return dataUrl;
    window.localStorage.setItem(storageKey(userId), dataUrl);
    window.dispatchEvent(new Event(EVENT));
    setPhoto(dataUrl);
    return dataUrl;
  };

  return { photo, savePhoto };
}

export function fileToPhotoDataUrl(file: File) {
  return fileToImageDataUrl(file, 512);
}

/**
 * Promotion slides are one standard banner, not arbitrary pictures: the carousel shows them at a
 * fixed 16:9 frame, so anything else gets cropped or blurred. Files far from that shape are refused
 * rather than silently mangled.
 */
export const BANNER_WIDTH = 1600;
export const BANNER_HEIGHT = 900;
export const BANNER_SPEC = `${BANNER_WIDTH} × ${BANNER_HEIGHT} px (16:9)`;
const BANNER_ASPECT = BANNER_WIDTH / BANNER_HEIGHT;
const MIN_BANNER_SOURCE_WIDTH = 1200;
const MIN_BANNER_SOURCE_HEIGHT = 675;
/** A source outside this range loses too much artwork to a centre crop to be worth accepting. */
const MIN_BANNER_SOURCE_ASPECT = 1.3;
const MAX_BANNER_SOURCE_ASPECT = 2.6;

/** Centres, crops and rescales to exactly {@link BANNER_WIDTH} × {@link BANNER_HEIGHT}. */
export function fileToBannerDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    if (!file.type.startsWith("image/")) {
      reject(new Error("Please choose a JPG or PNG image."));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error("Image must be under 5 MB."));
      return;
    }
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    const fail = (message: string) => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(message));
    };
    image.onload = () => {
      const aspect = image.width / image.height;
      if (image.width < MIN_BANNER_SOURCE_WIDTH || image.height < MIN_BANNER_SOURCE_HEIGHT) {
        fail(
          `A banner must be at least ${MIN_BANNER_SOURCE_WIDTH} × ${MIN_BANNER_SOURCE_HEIGHT} px. ` +
            `This image is ${image.width} × ${image.height} px.`,
        );
        return;
      }
      if (aspect < MIN_BANNER_SOURCE_ASPECT || aspect > MAX_BANNER_SOURCE_ASPECT) {
        fail(
          `A banner is landscape and close to 16:9 (${BANNER_SPEC}). ` +
            `This image is ${aspect.toFixed(2)}:1, so too much of it would be cropped away.`,
        );
        return;
      }
      const cropWidth = aspect > BANNER_ASPECT ? image.height * BANNER_ASPECT : image.width;
      const cropHeight = aspect > BANNER_ASPECT ? image.height : image.width / BANNER_ASPECT;
      const cropX = (image.width - cropWidth) / 2;
      const cropY = (image.height - cropHeight) / 2;

      const canvas = document.createElement("canvas");
      canvas.width = BANNER_WIDTH;
      canvas.height = BANNER_HEIGHT;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        fail("Could not process that image.");
        return;
      }
      ctx.drawImage(image, cropX, cropY, cropWidth, cropHeight, 0, 0, BANNER_WIDTH, BANNER_HEIGHT);
      URL.revokeObjectURL(objectUrl);
      resolve(canvas.toDataURL("image/jpeg", 0.9));
    };
    image.onerror = () => fail("Could not read that image.");
    image.src = objectUrl;
  });
}

/** True when any sampled pixel is not fully opaque, i.e. the picture is a cut-out rather than a photo. */
function hasTransparentPixels(ctx: CanvasRenderingContext2D, width: number, height: number) {
  try {
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 255) return true;
    }
  } catch {
    // A tainted canvas cannot be read; encoding as JPEG is still correct for an ordinary photo.
    return false;
  }
  return false;
}

function fileToImageDataUrl(file: File, maxSide: number) {
  return new Promise<string>((resolve, reject) => {
    if (!file.type.startsWith("image/")) {
      reject(new Error("Please choose a JPG or PNG image."));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error("Image must be under 5 MB."));
      return;
    }
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Could not process that image."));
        return;
      }
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(objectUrl);
      // JPEG has no alpha, so encoding a cut-out as JPEG paints the removed background white and the
      // portrait frame loses the point. Only a source that actually has transparent pixels is kept as PNG.
      resolve(canvas.toDataURL(hasTransparentPixels(ctx, canvas.width, canvas.height) ? "image/png" : "image/jpeg", 0.88));
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not read that image."));
    };
    image.src = objectUrl;
  });
}

export function doctorInitials(firstName?: string, lastName?: string) {
  return `${firstName?.[0] ?? ""}${lastName?.[0] ?? ""}`.toUpperCase() || "DR";
}

export function isCompactViewport() {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches;
}
