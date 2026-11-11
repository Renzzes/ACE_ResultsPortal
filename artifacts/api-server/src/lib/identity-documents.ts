import path from "node:path";
import multer from "multer";
import type { IdentityDocumentRow } from "@workspace/db";
import { createSealedEvidenceStore } from "./sealed-evidence-store";

/**
 * Government ID (front and back) collected at portal registration so a human can review who
 * opened the account. Onboarding only: never attached to result viewing.
 *
 * Uploads are untrusted (no virus scanning in this stack): they are held in memory only, must
 * be JPEG or PNG by magic bytes, are encrypted before they touch disk, live outside the web
 * root and the results root, and are only ever rendered to a reviewer inside an <img>.
 */

export const IDENTITY_DOCUMENT_MAX_BYTES_ENV = "IDENTITY_DOCUMENT_MAX_BYTES";
export const IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS_ENV = "IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS";
export const IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS_ENV = "IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS";

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_BYTES_CEILING = 5 * 1024 * 1024;
const DEFAULT_APPROVED_RETENTION_HOURS = 24;
export const APPROVED_RETENTION_HOURS_MAX = 7 * 24;
const DEFAULT_REJECTED_RETENTION_DAYS = 7;
export const REJECTED_RETENTION_DAYS_MAX = 30;
/** A submission whose account was never created is deleted after this long. */
export const ABANDONED_SUBMISSION_HOURS = 24;
/** Submissions accepted per Hospital Patient ID per rolling 24 hours. */
export const IDENTITY_DOCUMENT_DAILY_SUBMISSIONS = 5;
const PURGE_BATCH = 200;

const ALLOWED_MIME = new Set(["image/jpeg", "image/png"]);
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png"]);

export const identityDocumentStore = createSealedEvidenceStore({
  purpose: "identity-document",
  rootEnvKey: "IDENTITY_DOCUMENT_ROOT",
  defaultRelativeRoot: "artifacts/api-server/data/identity-documents",
  prefix: "id-documents",
});

function integerEnv(key: string): number | null {
  const raw = process.env[key]?.trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

export function identityDocumentMaxBytes(): number {
  const configured = integerEnv(IDENTITY_DOCUMENT_MAX_BYTES_ENV);
  return Math.min(configured && configured > 0 ? configured : DEFAULT_MAX_BYTES, MAX_BYTES_CEILING);
}

/** Hours an approved submission's images are kept before deletion. 0 deletes on the next run. */
export function approvedRetentionHours(): number {
  const configured = integerEnv(IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS_ENV) ?? DEFAULT_APPROVED_RETENTION_HOURS;
  return Math.min(configured, APPROVED_RETENTION_HOURS_MAX);
}

export function rejectedRetentionDays(): number {
  const configured = integerEnv(IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS_ENV) ?? DEFAULT_REJECTED_RETENTION_DAYS;
  return Math.min(configured, REJECTED_RETENTION_DAYS_MAX);
}

/**
 * The ID upload parser, separate from the results upload: memory storage (plaintext never
 * written to disk), JPEG/PNG only, a small per-file cap, exactly the two expected fields.
 * Results upload limits are untouched.
 */
export function identityDocumentUpload() {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: identityDocumentMaxBytes(), files: 2, fields: 0 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if ((file.fieldname === "front" || file.fieldname === "back") && ALLOWED_MIME.has(file.mimetype) && ALLOWED_EXTENSIONS.has(ext)) {
        cb(null, true);
        return;
      }
      cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
    },
  }).fields([
    { name: "front", maxCount: 1 },
    { name: "back", maxCount: 1 },
  ]);
}

export type IdentityGateDecision =
  | { allowed: true }
  | { allowed: false; code: "IDENTITY_REVIEW_PENDING" | "IDENTITY_REVIEW_REJECTED"; error: string };

/**
 * Portal sign-in gate. No submission (accounts made before this control, or by staff at the
 * desk) is allowed; a pending or rejected submission is not.
 */
export function identityLoginDecision(latest: IdentityDocumentRow[]): IdentityGateDecision {
  const status = latest[0]?.reviewStatus;
  if (!status || status === "approved") return { allowed: true };
  if (status === "rejected") {
    const reason = latest[0]?.reviewReason?.trim();
    return {
      allowed: false,
      code: "IDENTITY_REVIEW_REJECTED",
      error: `Your ID was not accepted${reason ? `: ${reason}` : "."} Use Register again to submit a new photo of your ID, or visit ACE Medical Records.`,
    };
  }
  return {
    allowed: false,
    code: "IDENTITY_REVIEW_PENDING",
    error: "Your ID is waiting for review by ACE Medical Records. You can sign in once it is approved.",
  };
}

/** Account creation needs a complete pending submission (front and back) for this HIS id. */
export function completePendingSubmission(latest: IdentityDocumentRow[]): string | null {
  if (latest.length === 0 || latest.some((row) => row.reviewStatus !== "pending")) return null;
  const sides = new Set(latest.map((row) => row.side));
  return sides.has("front") && sides.has("back") ? latest[0]!.submissionId : null;
}

export interface IdentityDocumentPurgeDeps {
  now: Date;
  approvedRetentionHours: number;
  rejectedRetentionDays: number;
  listImagesDue: (input: {
    approvedBefore: Date;
    rejectedBefore: Date;
    abandonedBefore: Date;
    limit: number;
  }) => Promise<IdentityDocumentRow[]>;
  removeFile: (fileKey: string) => void;
  markImageDeleted: (id: number) => Promise<void>;
}

/** Deletes ID images whose retention has passed. Hash, verdict, reviewer and times remain. */
export async function purgeIdentityDocumentImages(deps: IdentityDocumentPurgeDeps): Promise<number> {
  const hour = 60 * 60 * 1000;
  const window = {
    approvedBefore: new Date(deps.now.getTime() - deps.approvedRetentionHours * hour),
    rejectedBefore: new Date(deps.now.getTime() - deps.rejectedRetentionDays * 24 * hour),
    abandonedBefore: new Date(deps.now.getTime() - ABANDONED_SUBMISSION_HOURS * hour),
    limit: PURGE_BATCH,
  };
  let deleted = 0;
  for (;;) {
    const rows = await deps.listImagesDue(window);
    for (const row of rows) {
      if (row.fileKey) deps.removeFile(row.fileKey);
      await deps.markImageDeleted(row.id);
      deleted += 1;
    }
    if (rows.length < PURGE_BATCH) return deleted;
  }
}

export type IdentityDocumentSubmissionView = {
  submissionId: string;
  patientHisId: string;
  patientId: number | null;
  status: IdentityDocumentRow["reviewStatus"];
  reviewReason: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  submittedAt: string;
  submittedIpAddress: string;
  submittedUserAgent: string | null;
  imagesDeletedAt: string | null;
  sides: Array<{ id: number; side: IdentityDocumentRow["side"]; sha256: string; sizeBytes: number; hasImage: boolean }>;
};

/** Groups the front and back rows of each submission for the review queue. */
export function groupSubmissions(rows: IdentityDocumentRow[]): IdentityDocumentSubmissionView[] {
  const bySubmission = new Map<string, IdentityDocumentSubmissionView>();
  for (const row of rows) {
    let view = bySubmission.get(row.submissionId);
    if (!view) {
      view = {
        submissionId: row.submissionId,
        patientHisId: row.patientHisId,
        patientId: row.patientId,
        status: row.reviewStatus,
        reviewReason: row.reviewReason,
        reviewedByName: row.reviewedByName,
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
        submittedAt: row.submittedAt.toISOString(),
        submittedIpAddress: row.submittedIpAddress,
        submittedUserAgent: row.submittedUserAgent,
        imagesDeletedAt: row.imagesDeletedAt?.toISOString() ?? null,
        sides: [],
      };
      bySubmission.set(row.submissionId, view);
    }
    view.sides.push({ id: row.id, side: row.side, sha256: row.sha256, sizeBytes: row.sizeBytes, hasImage: row.fileKey != null });
  }
  for (const view of bySubmission.values()) view.sides.sort((a, b) => (a.side === "front" ? -1 : b.side === "front" ? 1 : 0));
  return [...bySubmission.values()];
}
