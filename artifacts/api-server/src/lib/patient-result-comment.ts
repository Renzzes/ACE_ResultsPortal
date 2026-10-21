/**
 * Patient-visible physician result comments → portal Messages.
 *
 * Internal result_reviews.comment rows stay private unless patient_visible=1.
 * Replies to those published comments are read-only by default
 * (PORTAL_ALLOW_PATIENT_RESULT_COMMENT_REPLIES=1 enables replies).
 */
import { messagesRepo, notificationsRepo, patientsRepo, type ResultRow } from "@workspace/db";
import {
  DirectThreadReuseRejectedError,
  openOrCreateDirectThread,
} from "./direct-thread";
import { resolveThreadPatientRepair } from "./thread-patient-ownership";
import { logAudit } from "./audit";
import { logger } from "./logger";
import { publishPersistedMessage } from "./message-live";
import type { Request } from "express";

export const RESULT_COMMENT_SUBJECT_PREFIX = "Result comment:";
export const RESULT_ATTACHMENT_MARKER = "ACE_RESULT_ATTACHMENT:";

export const PATIENT_VISIBLE_SCHEMA_MESSAGE =
  "Patient-visible result comments require dbo.result_reviews.patient_visible. Run docs/migration/sql/018_result_reviews_patient_visible.sql against ACE_ResultsPortal.";

/** Allowed category values in attachment markers (fail closed on unknown). */
const ATTACHMENT_CATEGORIES = new Set([
  "laboratory",
  "radiology",
  "cardiology",
  "pathology",
  "other",
]);

export type ResultCommentAttachment = {
  resultId: number;
  originalFileName: string;
  category: string;
};

export function patientResultCommentRepliesEnabled(): boolean {
  const raw = (process.env.PORTAL_ALLOW_PATIENT_RESULT_COMMENT_REPLIES ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function isResultCommentSubject(subject: string | null | undefined): boolean {
  return Boolean(subject?.trim().toLowerCase().startsWith(RESULT_COMMENT_SUBJECT_PREFIX.toLowerCase()));
}

export function allowsPatientReplyOnThread(subject: string | null | undefined): boolean {
  if (!isResultCommentSubject(subject)) return true;
  return patientResultCommentRepliesEnabled();
}

export function parseShareWithPatient(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

export function encodeResultAttachmentMarker(attachment: ResultCommentAttachment): string {
  return `${RESULT_ATTACHMENT_MARKER}${JSON.stringify(attachment)}`;
}

/**
 * Parse machine-readable attachment footer from a published result-comment body.
 * Malformed / overlong / unknown-shape markers fail closed (return null).
 */
export function parseResultAttachmentFromBody(body: string): ResultCommentAttachment | null {
  const idx = body.lastIndexOf(RESULT_ATTACHMENT_MARKER);
  if (idx < 0) return null;
  const raw = body.slice(idx + RESULT_ATTACHMENT_MARKER.length).trim();
  if (!raw || raw.length > 512) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ResultCommentAttachment>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const resultId = Number(parsed.resultId);
    if (!Number.isInteger(resultId) || resultId <= 0) return null;
    const originalFileName =
      typeof parsed.originalFileName === "string" && parsed.originalFileName.trim()
        ? parsed.originalFileName.trim().slice(0, 255)
        : "Diagnostic result";
    const categoryRaw =
      typeof parsed.category === "string" && parsed.category.trim()
        ? parsed.category.trim().toLowerCase()
        : "other";
    const category = ATTACHMENT_CATEGORIES.has(categoryRaw) ? categoryRaw : "other";
    return { resultId, originalFileName, category };
  } catch {
    return null;
  }
}

/**
 * Attachments are only returned when the referenced result belongs to the
 * authenticated patient (authoritative DB check, not trusted marker text).
 */
export function attachmentBelongsToPatient(
  attachment: ResultCommentAttachment,
  resultPatientId: number | null | undefined,
  authenticatedPatientId: number,
): boolean {
  if (resultPatientId == null) return false;
  return (
    Number(resultPatientId) === Number(authenticatedPatientId) &&
    Number.isInteger(attachment.resultId) &&
    attachment.resultId > 0
  );
}

/** Human-readable body without the machine marker (patients never need to see the JSON footer). */
export function displayBodyWithoutAttachmentMarker(body: string): string {
  const idx = body.lastIndexOf(`\n${RESULT_ATTACHMENT_MARKER}`);
  if (idx >= 0) return body.slice(0, idx).trimEnd();
  const bare = body.lastIndexOf(RESULT_ATTACHMENT_MARKER);
  if (bare >= 0) return body.slice(0, bare).trimEnd();
  return body;
}

export function buildResultCommentMessageBody(input: {
  physicianName: string;
  category: string;
  originalFileName: string;
  comment: string;
  resultId: number;
}): string {
  const attachment = encodeResultAttachmentMarker({
    resultId: input.resultId,
    originalFileName: input.originalFileName,
    category: input.category,
  });
  const lines = [
    `${input.physicianName} shared a comment on your diagnostic result.`,
    "",
    `Result: ${input.originalFileName}`,
    `Type: ${input.category}`,
    "",
    input.comment,
    "",
    "This message is for routine portal communication, not emergencies. For urgent concerns, contact ACE Medical Center Cebu directly.",
    "",
    attachment,
  ];
  return lines.join("\n");
}

export function buildResultCommentNotification(input: {
  physicianName: string;
  originalFileName: string;
}): { title: string; body: string } {
  const file = input.originalFileName.trim() || "your diagnostic result";
  return {
    title: "Doctor's comment on your result",
    body: `${input.physicianName} commented on ${file}. Open Messages to read it.`,
  };
}

export function buildResultCommentSubject(originalFileName: string): string {
  const trimmed = originalFileName.trim() || "diagnostic result";
  const short = trimmed.length > 80 ? `${trimmed.slice(0, 77)}…` : trimmed;
  return `${RESULT_COMMENT_SUBJECT_PREFIX} ${short}`;
}

/**
 * Publish a patient-visible review comment into the patient's Messages inbox.
 * Failures are logged; review persistence remains authoritative.
 *
 * Thread ownership:
 * - New thread: patient_id set at create.
 * - Reuse with null patient_id: set to the result's patient.
 * - Reuse with matching patient_id: keep as-is (subject may be refreshed for result comments).
 * - Reuse with a different patient_id: reject — never reassign the thread.
 */
export async function publishPatientVisibleResultComment(input: {
  req: Request;
  result: ResultRow;
  physicianUserId: number;
  physicianName: string;
  comment: string;
}): Promise<{ ok: true; threadId: number } | { ok: false; reason: string }> {
  const comment = input.comment.trim();
  if (!comment) return { ok: false, reason: "empty_comment" };

  if (!(await notificationsRepo.messagingSchemaReady())) {
    return { ok: false, reason: "messaging_schema_missing" };
  }

  const patient = await patientsRepo.findPatientById(input.result.patientId);
  if (!patient?.portalUserId) {
    return { ok: false, reason: "patient_portal_user_missing" };
  }

  const subject = buildResultCommentSubject(input.result.originalFileName);
  const body = buildResultCommentMessageBody({
    physicianName: input.physicianName,
    category: input.result.category,
    originalFileName: input.result.originalFileName,
    comment,
    resultId: input.result.id,
  });

  /** Captured under applock inside openOrCreateDirectThread before insert. */
  let reusedExistingSubject: string | null = null;
  let reusedPatientAction: "none" | "set_null_patient" | null = null;

  try {
    const created = await openOrCreateDirectThread({
      actorUserId: input.physicianUserId,
      recipientUserId: patient.portalUserId,
      subject,
      body,
      patientId: patient.id,
      notification: buildResultCommentNotification({
        physicianName: input.physicianName,
        originalFileName: input.result.originalFileName,
      }),
      validateReuse: (existing) => {
        const repair = resolveThreadPatientRepair(existing.patientId, patient.id);
        if (!repair.ok) return { ok: false, reason: repair.reason };
        reusedExistingSubject = existing.subject ?? null;
        reusedPatientAction = repair.action;
        return { ok: true };
      },
      audit: async (tx, threadId, reused) => {
        if (reused) {
          const setSubject =
            !reusedExistingSubject?.trim() || isResultCommentSubject(reusedExistingSubject);
          await messagesRepo.updateThreadMeta(
            {
              threadId,
              patientIdIfNull:
                reusedPatientAction === "set_null_patient" ? patient.id : undefined,
              ...(setSubject ? { subject, setSubject: true } : { setSubject: false }),
            },
            tx,
          );
        }
        await logAudit(
          {
            action: "edit",
            req: input.req,
            userId: input.physicianUserId,
            resultId: input.result.id,
            patientHisId: patient.patientHisId,
            details: reused
              ? `patient_visible_result_comment_reused threadId=${threadId}`
              : `patient_visible_result_comment_published threadId=${threadId}`,
          },
          tx,
        );
      },
    });

    logger.info(
      {
        resultId: input.result.id,
        threadId: created.id,
        reused: created.reused,
        repliesEnabled: patientResultCommentRepliesEnabled(),
      },
      "patient_visible_result_comment_published",
    );
    if (created.message) {
      try {
        await publishPersistedMessage({
          conversationId: created.id,
          senderUserId: created.message.senderUserId,
          messageId: created.message.id,
          body: created.message.body,
          createdAt: created.message.createdAt,
          recipientUserIds: [input.physicianUserId, patient.portalUserId],
        });
      } catch (err) {
        logger.error({ err, threadId: created.id }, "Message live publish failed");
      }
    }
    return { ok: true, threadId: created.id };
  } catch (err) {
    if (err instanceof DirectThreadReuseRejectedError) {
      logger.warn(
        { resultId: input.result.id, reason: err.reason },
        "patient_visible_result_comment_thread_conflict",
      );
      return { ok: false, reason: err.reason };
    }
    logger.error({ err, resultId: input.result.id }, "patient_visible_result_comment_publish_failed");
    return { ok: false, reason: "publish_failed" };
  }
}
