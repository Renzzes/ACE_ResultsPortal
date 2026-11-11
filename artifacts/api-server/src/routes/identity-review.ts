import { Router, type Response } from "express";
import { identityCapturesRepo, usersRepo } from "@workspace/db";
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
