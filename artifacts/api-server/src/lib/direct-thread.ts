/**
 * Open an existing 1-to-1 thread or create exactly one.
 * Caller must already have authorized the recipient.
 * Pair creation is serialized with sp_getapplock inside the transaction.
 */
import {
  messagesRepo,
  notificationsRepo,
  withTransaction,
  type DbTransaction,
  type MessageThreadRow,
} from "@workspace/db";
import { messageReceivedNotificationInput } from "./portal-messaging";

export class DirectThreadReuseRejectedError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`DIRECT_THREAD_REUSE_REJECTED:${reason}`);
    this.name = "DirectThreadReuseRejectedError";
    this.reason = reason;
  }
}

export async function openOrCreateDirectThread(input: {
  actorUserId: number;
  recipientUserId: number;
  subject: string;
  body: string | null;
  patientId: number | null;
  /**
   * Optional gate before inserting into a reused thread.
   * Throw DirectThreadReuseRejectedError (or return { ok:false }) to abort safely.
   */
  validateReuse?: (
    existing: MessageThreadRow,
  ) =>
    | { ok: true }
    | { ok: false; reason: string }
    | Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * Reuse is normally automatic for the newest open pair thread. Return true to
   * keep a distinct conversation instead (e.g. a doctor comment thread must not
   * absorb a patient's free-form chat, and vice versa).
   */
  preferNewThreadWhen?: (
    existing: MessageThreadRow,
  ) => boolean | Promise<boolean>;
  audit: (tx: DbTransaction, threadId: number, reused: boolean) => Promise<void>;
  /** Replaces the generic "New Message" notification text for the recipient. */
  notification?: { title: string; body: string };
}): Promise<{
  id: number;
  subject: string;
  reused: boolean;
  message: { id: number; senderUserId: number; body: string; createdAt: Date } | null;
}> {
  return withTransaction(async (tx) => {
    await messagesRepo.acquireDirectPairLock(input.actorUserId, input.recipientUserId, tx);
    const existing = await messagesRepo.findOpenDirectThread(
      input.actorUserId,
      input.recipientUserId,
      tx,
    );
    if (existing) {
      if (!(input.preferNewThreadWhen && (await input.preferNewThreadWhen(existing)))) {
        if (input.validateReuse) {
          const decision = await input.validateReuse(existing);
          if (!decision.ok) {
            throw new DirectThreadReuseRejectedError(decision.reason);
          }
        }
        let message: { id: number; senderUserId: number; body: string; createdAt: Date } | null = null;
        if (input.body) {
          const row = await messagesRepo.insertMessage(
            { threadId: existing.id, senderUserId: input.actorUserId, body: input.body },
            tx,
          );
          message = {
            id: row.id,
            senderUserId: row.senderUserId,
            body: row.body,
            createdAt: row.createdAt,
          };
          await notificationsRepo.insertNotification(
            {
              recipientUserId: input.recipientUserId,
              ...messageReceivedNotificationInput(existing.id),
              ...input.notification,
            },
            tx,
          );
        } else {
          await messagesRepo.touchThread(existing.id, tx);
        }
        await input.audit(tx, existing.id, true);
        return { id: existing.id, subject: existing.subject, reused: true, message };
      }
    }

    const { thread, firstMessage } = await messagesRepo.createThread(
      {
        subject: input.subject,
        patientId: input.patientId,
        createdById: input.actorUserId,
        participantUserIds: [input.recipientUserId],
        firstMessageBody: input.body ?? undefined,
      },
      tx,
    );
    if (firstMessage) {
      await notificationsRepo.insertNotification(
        {
          recipientUserId: input.recipientUserId,
          ...messageReceivedNotificationInput(thread.id),
          ...input.notification,
        },
        tx,
      );
    }
    await input.audit(tx, thread.id, false);
    return {
      id: thread.id,
      subject: thread.subject,
      reused: false,
      message: firstMessage
        ? {
            id: firstMessage.id,
            senderUserId: firstMessage.senderUserId,
            body: firstMessage.body,
            createdAt: firstMessage.createdAt,
          }
        : null,
    };
  });
}
