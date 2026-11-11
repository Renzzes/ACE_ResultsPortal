import { customFetch } from "@workspace/api-client-react";

export type IdentityCaptureReviewStatus = "captured" | "declined" | "missing" | "image_purged";

export type IdentityCaptureReviewRow = {
  id: number;
  grantRef: string;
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
  /** Null for records made before the location tag existed. */
  location: {
    status: "captured" | "denied" | "unavailable" | "timeout" | "unsupported";
    latitude: number | null;
    longitude: number | null;
    accuracyM: number | null;
    recordedAt: string | null;
  } | null;
};

export function fetchIdentityCaptures(patientHisId: string) {
  return customFetch<{ status: "ok" | "unavailable"; captures: IdentityCaptureReviewRow[] }>(
    `/api/identity-captures?patientHisId=${encodeURIComponent(patientHisId)}`,
  );
}

export function fetchIdentityCaptureImageUrl(id: number) {
  return customFetch<{ url: string; expiresAt: string }>(`/api/identity-captures/${id}/image-url`);
}

export type IdentityDocumentSubmission = {
  submissionId: string;
  patientHisId: string;
  patientId: number | null;
  status: "pending" | "approved" | "rejected" | "superseded" | "expired";
  reviewReason: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  submittedAt: string;
  submittedIpAddress: string;
  submittedUserAgent: string | null;
  imagesDeletedAt: string | null;
  sides: Array<{ id: number; side: "front" | "back"; sha256: string; sizeBytes: number; hasImage: boolean }>;
};

export function fetchIdentityDocuments(status: "pending" | "reviewed") {
  return customFetch<{ status: "ok" | "unavailable"; submissions: IdentityDocumentSubmission[] }>(
    `/api/identity-documents?status=${status}`,
  );
}

export function fetchIdentityDocumentImageUrl(id: number) {
  return customFetch<{ url: string; expiresAt: string }>(`/api/identity-documents/${id}/image-url`);
}

export function reviewIdentityDocuments(submissionId: string, decision: "approve" | "reject", reason: string) {
  return customFetch<IdentityDocumentSubmission>(`/api/identity-documents/submissions/${submissionId}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision, reason }),
  });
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
