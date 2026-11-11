import { identityCapturesRepo, identityDocumentsRepo } from "@workspace/db";
import { logger } from "./logger";
import {
  identityCaptureRetentionDays,
  identityCaptureStore,
  purgeExpiredIdentityCaptures,
} from "./identity-capture";
import {
  approvedRetentionHours,
  identityDocumentStore,
  purgeIdentityDocumentImages,
  rejectedRetentionDays,
} from "./identity-documents";

/** In-process retention worker, alongside the scheduled-release worker. Runs hourly. */
const INTERVAL_MS = 60 * 60 * 1000;
let timer: NodeJS.Timeout | null = null;

export async function runRetentionPurgeOnce(now = new Date()): Promise<void> {
  try {
    if (await identityCapturesRepo.schemaReady()) {
      const purged = await purgeExpiredIdentityCaptures({
        now,
        retentionDays: identityCaptureRetentionDays(),
        listImagesCapturedBefore: identityCapturesRepo.listImagesCapturedBefore,
        removeFile: identityCaptureStore.remove,
        markImagePurged: identityCapturesRepo.markImagePurged,
      });
      if (purged > 0) logger.info({ purged }, "identity_capture_images_purged");
    }
  } catch (err) {
    logger.error({ err }, "Identity capture retention purge failed");
  }
  try {
    if (await identityDocumentsRepo.schemaReady()) {
      const deleted = await purgeIdentityDocumentImages({
        now,
        approvedRetentionHours: approvedRetentionHours(),
        rejectedRetentionDays: rejectedRetentionDays(),
        listImagesDue: identityDocumentsRepo.listImagesDue,
        removeFile: identityDocumentStore.remove,
        markImageDeleted: identityDocumentsRepo.markImageDeleted,
      });
      if (deleted > 0) logger.info({ deleted }, "identity_document_images_deleted");
    }
  } catch (err) {
    logger.error({ err }, "Identity document retention purge failed");
  }
}

export function startRetentionPurgeJob(): void {
  if (timer) return;
  void runRetentionPurgeOnce();
  timer = setInterval(() => {
    void runRetentionPurgeOnce();
  }, INTERVAL_MS);
  timer.unref?.();
}

export function stopRetentionPurgeJob(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
