import { customFetch } from "@workspace/api-client-react";

export type IdentityCaptureReviewStatus = "captured" | "declined" | "missing" | "image_purged";

export type IdentityCaptureReviewRow = {
  id: number;
  patientHisId: string;
  resultId: number | null;
  resultLabel: string;
  status: IdentityCaptureReviewStatus;
  declineReason: string | null;
  hasImage: boolean;
  sha256: string | null;
  sizeBytes: number | null;
  unlockedAt: string;
  unlockIpAddress: string;
  unlockUserAgent: string | null;
  resolvedAt: string | null;
  captureIpAddress: string | null;
  captureUserAgent: string | null;
  imagePurgedAt: string | null;
};

export function fetchIdentityCaptures(patientHisId: string) {
  return customFetch<{ status: "ok" | "unavailable"; captures: IdentityCaptureReviewRow[] }>(
    `/api/identity-captures?patientHisId=${encodeURIComponent(patientHisId)}`,
  );
}

export function fetchIdentityCaptureImageUrl(id: number) {
  return customFetch<{ url: string; expiresAt: string }>(`/api/identity-captures/${id}/image-url`);
}

export const DECLINE_REASON_LABELS: Record<string, string> = {
  user_declined: "Patient skipped the photo",
  permission_denied: "Camera permission denied",
  no_camera: "No camera on the device",
  insecure_context: "Connection was not secure",
  unsupported: "Browser cannot use a camera",
  camera_error: "Camera failed to start",
  upload_failed: "Photo could not be uploaded",
};
