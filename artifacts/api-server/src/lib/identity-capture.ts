import {
  IDENTITY_CAPTURE_DECLINE_REASONS,
  type IdentityCaptureDeclineReason,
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
  };
}
