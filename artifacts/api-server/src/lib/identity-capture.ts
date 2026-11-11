import {
  IDENTITY_CAPTURE_DECLINE_REASONS,
  IDENTITY_CAPTURE_LOCATION_STATUSES,
  type IdentityCaptureDeclineReason,
  type IdentityCaptureLocation,
  type IdentityCaptureRow,
} from "@workspace/db";
import { createSealedEvidenceStore } from "./sealed-evidence-store";

/**
 * Accountability photo taken when a patient opens a result: who was holding the device.
 * Not identity proof, no face matching. A patient who declines still sees the result.
 */

export const IDENTITY_CAPTURE_MAX_BYTES_ENV = "IDENTITY_CAPTURE_MAX_BYTES";
export const IDENTITY_CAPTURE_RETENTION_DAYS_ENV = "IDENTITY_CAPTURE_RETENTION_DAYS";

const DEFAULT_MAX_BYTES = 512 * 1024;
const MAX_BYTES_CEILING = 2 * 1024 * 1024;
const DEFAULT_RETENTION_DAYS = 90;
export const RETENTION_DAYS_MIN = 7;
export const RETENTION_DAYS_MAX = 365;
/** Captures accepted per patient per rolling 24 hours; one per grant is enforced separately. */
export const IDENTITY_CAPTURE_DAILY_LIMIT = 30;
const PURGE_BATCH = 200;

export const identityCaptureStore = createSealedEvidenceStore({
  purpose: "identity-capture",
  rootEnvKey: "IDENTITY_EVIDENCE_ROOT",
  defaultRelativeRoot: "artifacts/api-server/data/identity-evidence",
  prefix: "captures",
});

function positiveInt(raw: string | undefined): number | null {
  const value = Number(raw?.trim());
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function identityCaptureMaxBytes(): number {
  return Math.min(positiveInt(process.env[IDENTITY_CAPTURE_MAX_BYTES_ENV]) ?? DEFAULT_MAX_BYTES, MAX_BYTES_CEILING);
}

/** Retention is always bounded: values outside 7–365 days are clamped, never ignored. */
export function identityCaptureRetentionDays(): number {
  const configured = positiveInt(process.env[IDENTITY_CAPTURE_RETENTION_DAYS_ENV]) ?? DEFAULT_RETENTION_DAYS;
  return Math.min(Math.max(configured, RETENTION_DAYS_MIN), RETENTION_DAYS_MAX);
}

export function parseDeclineReason(value: unknown): IdentityCaptureDeclineReason | null {
  return typeof value === "string" && (IDENTITY_CAPTURE_DECLINE_REASONS as readonly string[]).includes(value)
    ? (value as IdentityCaptureDeclineReason)
    : null;
}

export const CAPTURE_LOCATION_HEADER = "x-capture-location";
const MAX_ACCURACY_M = 100_000;
const MAX_FIX_AGE_MS = 24 * 60 * 60 * 1000;

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * The location tag sent with a photo, as the device reported it. Anything malformed is treated
 * as "not sent" (null) rather than guessed; a fix time far from now is kept without its time.
 */
export function parseCaptureLocation(header: unknown, now = new Date()): IdentityCaptureLocation | null {
  if (typeof header !== "string" || header.length > 300) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(header) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const status = raw.status;
  if (typeof status !== "string" || !(IDENTITY_CAPTURE_LOCATION_STATUSES as readonly string[]).includes(status)) {
    return null;
  }
  if (status !== "captured") {
    return { status: status as IdentityCaptureLocation["status"], latitude: null, longitude: null, accuracyM: null, recordedAt: null };
  }
  const { latitude, longitude, accuracy } = raw;
  if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  const accuracyM =
    typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= MAX_ACCURACY_M
      ? Math.round(accuracy)
      : null;
  const at = typeof raw.at === "string" ? new Date(raw.at) : null;
  const recordedAt = at && !Number.isNaN(at.getTime()) && Math.abs(now.getTime() - at.getTime()) <= MAX_FIX_AGE_MS ? at : null;
  return { status: "captured", latitude: round6(latitude), longitude: round6(longitude), accuracyM, recordedAt };
}

export interface IdentityCapturePurgeDeps {
  now: Date;
  retentionDays: number;
  listImagesCapturedBefore: (before: Date, limit: number) => Promise<IdentityCaptureRow[]>;
  removeFile: (fileKey: string) => void;
  markImagePurged: (id: number) => Promise<void>;
}

/**
 * Deletes capture images older than the retention window. The row (who, which document,
 * IP, user agent, times, SHA-256) stays; only the photo goes. Returns how many were purged.
 */
export async function purgeExpiredIdentityCaptures(deps: IdentityCapturePurgeDeps): Promise<number> {
  const before = new Date(deps.now.getTime() - deps.retentionDays * 24 * 60 * 60 * 1000);
  let purged = 0;
  for (;;) {
    const rows = await deps.listImagesCapturedBefore(before, PURGE_BATCH);
    for (const row of rows) {
      if (row.fileKey) deps.removeFile(row.fileKey);
      await deps.markImagePurged(row.id);
      purged += 1;
    }
    if (rows.length < PURGE_BATCH) return purged;
  }
}

export type IdentityCaptureReviewStatus = "captured" | "declined" | "missing" | "image_purged";

/** What the staff review screen shows. A pending row is reported as "missing", never guessed. */
export function formatIdentityCaptureForReview(row: IdentityCaptureRow) {
  const reviewStatus: IdentityCaptureReviewStatus =
    row.status === "declined"
      ? "declined"
      : row.status === "pending"
        ? "missing"
        : row.fileKey
          ? "captured"
          : "image_purged";
  return {
    id: row.id,
    /** Same 8 characters the open document's watermark shows as "Ref". */
    grantRef: row.grantId.slice(0, 8),
    patientHisId: row.patientHisId,
    resultId: row.resultId,
    resultLabel: row.resultLabel,
    status: reviewStatus,
    declineReason: row.declineReason,
    hasImage: reviewStatus === "captured",
    sha256: row.sha256,
    sizeBytes: row.sizeBytes,
    unlockedAt: row.unlockedAt.toISOString(),
    unlockIpAddress: row.unlockIpAddress,
    unlockUserAgent: row.unlockUserAgent,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    captureIpAddress: row.captureIpAddress,
    captureUserAgent: row.captureUserAgent,
    imagePurgedAt: row.imagePurgedAt?.toISOString() ?? null,
    location: row.location
      ? {
          status: row.location.status,
          latitude: row.location.latitude,
          longitude: row.location.longitude,
          accuracyM: row.location.accuracyM,
          recordedAt: row.location.recordedAt?.toISOString() ?? null,
        }
      : null,
  };
}
