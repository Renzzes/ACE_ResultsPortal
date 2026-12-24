import { notificationsRepo, type Promotion } from "@workspace/db";
import { logger } from "./logger";

/** Notification type for a slide the admin publishes to the patient dashboard carousel. */
export const PATIENT_PROMOTION_PUBLISHED_TYPE = "promotion_published";

/**
 * Tell every portal patient about a new "Promotions and Updates" slide. Deduped by
 * (recipient, type, promotion id), so reactivating the same slide does not spam the bell twice and a
 * withdrawn slide (delete / deactivate) can be cleared with deleteByEntity and re-announced later.
 *
 * Consistency: the promotion row is already committed when this runs; a failed fan-out leaves the
 * slide visible on the dashboard, it never hides it.
 */
export async function notifyPortalPromotionPublished(promotion: Promotion): Promise<number> {
  const recipients = await notificationsRepo.listActivePortalPatientUserIds();
  if (recipients.length === 0) return 0;

  const created = await notificationsRepo.insertNotificationsDeduped(recipients, {
    type: PATIENT_PROMOTION_PUBLISHED_TYPE,
    title: "New update from the clinic",
    body: `${promotion.title}. See Promotions and Updates on your portal dashboard.`,
    entityType: "promotion",
    entityId: promotion.id,
    priority: "normal",
  });

  if (created > 0) {
    logger.info(
      { promotionId: promotion.id, recipients: recipients.length, created },
      "patient_promotion_published_notification",
    );
  }
  return created;
}

/** Removes the bell entries for a slide that is no longer shown. */
export async function withdrawPortalPromotionNotification(promotionId: number): Promise<void> {
  const deleted = await notificationsRepo.deleteByEntity(
    PATIENT_PROMOTION_PUBLISHED_TYPE,
    "promotion",
    promotionId,
  );
  if (deleted > 0) {
    logger.info({ promotionId, deleted }, "patient_promotion_notification_withdrawn");
  }
}

/**
 * One INSERT per portal patient, so the admin's save is answered first and the bell entries follow.
 * A banner that fails to announce itself is still visible on the dashboard.
 */
export function queuePortalPromotionNotification(promotion: Promotion): void {
  void notifyPortalPromotionPublished(promotion).catch((err) => {
    logger.warn({ err, promotionId: promotion.id }, "patient_promotion_published_notification_failed");
  });
}

export function queuePortalPromotionNotificationWithdrawal(promotionId: number): void {
  void withdrawPortalPromotionNotification(promotionId).catch((err) => {
    logger.warn({ err, promotionId }, "patient_promotion_notification_withdrawal_failed");
  });
}
