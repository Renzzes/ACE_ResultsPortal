import { Router, type Response } from "express";
import { identityCapturesRepo, identityDocumentsRepo, usersRepo } from "@workspace/db";
import { groupSubmissions, identityDocumentStore } from "../lib/identity-documents";
import { runRetentionPurgeOnce } from "../lib/retention-purge";
import { requireAuth } from "../middlewares/auth";
import { denyAccess, logAudit } from "../lib/audit";
import { canReviewIdentityEvidence } from "../lib/rbac";
import { signEvidenceViewToken, verifyEvidenceViewToken } from "../lib/auth";
import { formatIdentityCaptureForReview, identityCaptureStore } from "../lib/identity-capture";
import { EVIDENCE_IMAGE_HEADERS, imageTypeFromMagic } from "../lib/sealed-evidence-store";
import { logger } from "../lib/logger";

/**
 * Staff review of identity evidence. Only Medical Records and administrators; every list and
 * every image view is audited. Patient tokens never pass requireAuth.
 */
const router = Router();

const EVIDENCE_VIEW_TTL_MS = 60 * 1000;
const REVIEW_LIST_LIMIT = 200;

async function allowReviewer(
  req: Parameters<typeof requireAuth>[0],
  res: Response,
  what: string,
): Promise<boolean> {
  if (canReviewIdentityEvidence(req.user!.role)) return true;
  await denyAccess(req, res, { error: "Forbidden", details: `Unauthorized attempt to ${what}` });
  return false;
}

router.get("/identity-captures", requireAuth, async (req, res): Promise<void> => {
  if (!(await allowReviewer(req, res, "list identity captures"))) return;
  const patientHisId = typeof req.query.patientHisId === "string" ? req.query.patientHisId.trim() : "";
  if (!patientHisId || patientHisId.length > 64) {
    res.status(400).json({ error: "Enter a Hospital Patient ID." });
    return;
  }
  if (!(await identityCapturesRepo.schemaReady())) {
    res.json({ status: "unavailable", captures: [] });
    return;
  }
  const rows = await identityCapturesRepo.listForPatientHisId(patientHisId, REVIEW_LIST_LIMIT);
  await logAudit({
    action: "view",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    patientHisId,
    details: JSON.stringify({ operation: "identity_capture_review", count: rows.length }),
  });
  res.json({ status: "ok", captures: rows.map(formatIdentityCaptureForReview) });
});

router.get("/identity-captures/:id/image-url", requireAuth, async (req, res): Promise<void> => {
  if (!(await allowReviewer(req, res, "view an identity capture image"))) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid capture id" });
    return;
  }
  if (!(await identityCapturesRepo.schemaReady())) {
    res.status(404).json({ error: "Capture not found" });
    return;
  }
  const row = await identityCapturesRepo.findById(id);
  if (!row || row.status !== "captured" || !row.fileKey) {
    res.status(404).json({ error: "No photo is stored for this record." });
    return;
  }
  const token = signEvidenceViewToken({ kind: "identity_capture", recordId: id, staffUserId: req.user!.userId });
  await logAudit({
    action: "view",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    patientHisId: row.patientHisId,
    resultId: row.resultId,
    details: JSON.stringify({ operation: "identity_capture_image_view", captureId: id }),
  });
  res.json({
    url: `/api/identity-evidence/${token}`,
    expiresAt: new Date(Date.now() + EVIDENCE_VIEW_TTL_MS).toISOString(),
  });
});

const REVIEW_REASON_MAX = 500;

router.get("/identity-documents", requireAuth, async (req, res): Promise<void> => {
  if (!(await allowReviewer(req, res, "list identity documents"))) return;
  const filter = req.query.status === "reviewed" ? "reviewed" : "pending";
  if (!(await identityDocumentsRepo.schemaReady())) {
    res.json({ status: "unavailable", submissions: [] });
    return;
  }
  const submissions = groupSubmissions(await identityDocumentsRepo.listSubmissions(filter, REVIEW_LIST_LIMIT));
  await logAudit({
    action: "view",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    details: JSON.stringify({ operation: "identity_document_queue", filter, count: submissions.length }),
  });
  res.json({ status: "ok", submissions });
});

router.get("/identity-documents/:id/image-url", requireAuth, async (req, res): Promise<void> => {
  if (!(await allowReviewer(req, res, "view an identity document"))) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid document id" });
    return;
  }
  const row = (await identityDocumentsRepo.schemaReady()) ? await identityDocumentsRepo.findById(id) : undefined;
  if (!row?.fileKey) {
    res.status(404).json({ error: "This ID image is no longer stored." });
    return;
  }
  const token = signEvidenceViewToken({ kind: "identity_document", recordId: id, staffUserId: req.user!.userId });
  await logAudit({
    action: "view",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    patientHisId: row.patientHisId,
    details: JSON.stringify({ operation: "identity_document_image_view", documentId: id, side: row.side }),
  });
  res.json({
    url: `/api/identity-evidence/${token}`,
    expiresAt: new Date(Date.now() + EVIDENCE_VIEW_TTL_MS).toISOString(),
  });
});

router.post(
  "/identity-documents/submissions/:submissionId/review",
  requireAuth,
  async (req, res): Promise<void> => {
    if (!(await allowReviewer(req, res, "review an identity document"))) return;
    const submissionId = String(req.params.submissionId);
    const decision = req.body?.decision === "approve" ? "approved" : req.body?.decision === "reject" ? "rejected" : null;
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!/^[A-Za-z0-9_-]{22}$/.test(submissionId) || !decision) {
      res.status(400).json({ error: "Choose approve or reject." });
      return;
    }
    if (reason.length > REVIEW_REASON_MAX || (decision === "rejected" && reason.length < 3)) {
      res.status(400).json({ error: "A rejection needs a reason the patient will see (3–500 characters)." });
      return;
    }
    if (!(await identityDocumentsRepo.schemaReady())) {
      res.status(503).json({ error: "Identity documents are not installed (migration 032)." });
      return;
    }
    const rows = await identityDocumentsRepo.reviewSubmission({
      submissionId,
      decision,
      reason: reason || null,
      reviewerId: req.user!.userId,
      reviewerName: req.user!.username,
    });
    if (rows.length === 0) {
      res.status(409).json({ error: "This submission was already reviewed, replaced, or is not registered yet." });
      return;
    }
    await logAudit({
      action: "identity_document_review",
      req,
      userId: req.user!.userId,
      userName: req.user!.username,
      patientHisId: rows[0]!.patientHisId,
      details: JSON.stringify({ operation: "identity_document_review", submissionId, decision, reason: reason || null }),
    });
    void runRetentionPurgeOnce();
    res.json(groupSubmissions(rows)[0]);
  },
);

/**
 * The signed URL an <img> uses. No bearer header (an <img> cannot send one); the token names one
 * record and one reviewer, lives 60 seconds, and the reviewer must still be an active reviewer.
 */
router.get("/identity-evidence/:token", async (req, res): Promise<void> => {
  const claims = verifyEvidenceViewToken(String(req.params.token));
  if (!claims) {
    res.status(401).json({ error: "This image link has expired. Open it again from the review screen." });
    return;
  }
  const reviewer = await usersRepo.findUserById(claims.staffUserId);
  if (!reviewer || !reviewer.isActive || !canReviewIdentityEvidence(reviewer.role)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  let image: Buffer | null = null;
  if (claims.kind === "identity_capture") {
    const row = await identityCapturesRepo.findById(claims.recordId);
    if (row?.fileKey) {
      try {
        image = identityCaptureStore.read(row.fileKey);
      } catch (err) {
        logger.error({ err, captureId: row.id }, "identity_capture_read_failed");
      }
    }
  } else {
    const row = await identityDocumentsRepo.findById(claims.recordId);
    if (row?.fileKey) {
      try {
        image = identityDocumentStore.read(row.fileKey);
      } catch (err) {
        logger.error({ err, documentId: row.id }, "identity_document_read_failed");
      }
    }
  }
  const type = image ? imageTypeFromMagic(image) : null;
  if (!image || !type) {
    res.status(404).json({ error: "This image is no longer available." });
    return;
  }
  res.set(EVIDENCE_IMAGE_HEADERS);
  res.type(type === "png" ? "image/png" : "image/jpeg");
  res.send(image);
});

export default router;
