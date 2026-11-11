import { identityCapturesRepo } from "@workspace/db";
import { logger } from "./logger";
import {
  identityCaptureRetentionDays,
  identityCaptureStore,
  purgeExpiredIdentityCaptures,
} from "./identity-capture";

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
