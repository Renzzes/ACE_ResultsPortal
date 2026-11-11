import express, { Router, type NextFunction, type Request, type Response } from "express";
import fs from "fs";
import {
  announcementsRepo,
  authSessionsRepo,
  hospitalPatientsRepo,
  identityCapturesRepo,
  notificationsRepo,
  patientsRepo,
  prescriptionsRepo,
  resultsRepo,
  schedulerAppointmentsRepo,
  usersRepo,
  type PrescriptionWithItems,
  type ResultRow,
  type SchedulerAppointmentRow,
} from "@workspace/db";
import { formatPatient } from "../lib/formatters";
import { listPortalAssignedDoctors } from "../lib/portal-assigned-doctors";
import { GetPortalResultDownloadUrlParams } from "@workspace/api-zod";
import { requirePortalAuth } from "../middlewares/auth";
import {
  signPortalToken,
  signPortalDownloadToken,
  compareAccessCode,
  comparePassword,
  hashPassword,
  sessionRefreshCookieName,
  REFRESH_COOKIE_NAME,
} from "../lib/auth";
import { expireLegacyRefreshCookie, refreshCookieOptions } from "../lib/cookies";
import { issueAuthSession, requestSessionOrigin } from "../lib/issue-auth-session";
import { createRateLimiter } from "../lib/rate-limit";
import { getFilePath, storedFileExists } from "../lib/storage";
import { denyAccess, logAudit, logAuditBestEffort } from "../lib/audit";
import { canPortalAccessResult } from "../lib/result-access";
import {
  accessCodeExpiredError,
  accessCodeExpiresAt,
  isExpiredAt,
  loadAccessCodeExpiryRules,
  resultAccessCodeExpiresAt,
} from "../lib/result-access-code-expiry";
import { formatPrescription } from "../lib/format-prescription";
import { resolvePortalPatientForLogin } from "../lib/portal-registration";
import { resolveActivePortalAccount } from "../lib/portal-activation";
import {
  GENERIC_VERIFY_MESSAGE,
  HIS_UNAVAILABLE_MESSAGE,
  parseRegisterPortalAccountBody,
  parseVerifyIdentityBody,
  registerPortalAccount,
  verifyIdentityForRegistration,
} from "../lib/portal-his-verify";
import {
  ASSISTED_RECOVERY_MESSAGE,
  confirmPasswordRecovery,
  EMAIL_UNAVAILABLE_MESSAGE,
  PORTAL_PASSWORD_REQUIREMENTS_MSG,
  RECOVERY_REQUEST_MESSAGE,
  requestPasswordRecovery,
  verifyPasswordRecoveryOtp,
} from "../lib/portal-recovery";
import {
  formatPortalProfile,
  profileAuditDetails,
  resolvePortalProfilePatient,
  updatePortalProfileContact,
} from "../lib/portal-profile";
import {
  DOWNLOAD_TOKEN_INVALID_ERROR,
  FILE_MISSING_ERROR,
  RESULTS_ACCESS_INVALID_ERROR,
  authorizePortalFileToken,
  authorizePortalResultGrant,
} from "../lib/portal-result-access";
import {
  downloadExpiryForGrant,
  issueResultGrant,
  revokeResultGrantsForPatient,
  revokeResultGrantsForSession,
  type ResultGrant,
} from "../lib/result-grants";
import { clientIp, clientUserAgent } from "../lib/client-ip";
import {
  IDENTITY_CAPTURE_DAILY_LIMIT,
  identityCaptureMaxBytes,
  identityCaptureStore,
  parseDeclineReason,
} from "../lib/identity-capture";
import { imageTypeFromMagic } from "../lib/sealed-evidence-store";
import {
  isValidRecipientEmail,
  normalizeRecipientEmail,
  resultCategoryLabel,
  verifyResultAccessCode,
} from "../lib/result-access-code";
import { isValidPortalPassword } from "../lib/portal-password-policy";
import {
  completeForcedPasswordChange,
  isForcedPasswordChangeRequired,
  isTemporaryPasswordExpired,
} from "../lib/patient-support";
import {
  buildPortalAppointmentsPayload,
  hospitalTodayIso,
} from "../lib/portal-appointments";
import {
  appointmentsSourceFromResult,
  buildCareHistoryEvents,
  CARE_HISTORY_SOURCE_LIMIT,
  type CareHistoryPayload,
  type CareHistorySources,
} from "../lib/portal-care-history";
import { logger } from "../lib/logger";

const router = Router();

const portalLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  message: { error: "Too many attempts. Try again later.", reason: "RATE_LIMITED" },
});

const identityVerifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: { error: "Too many attempts. Try again later.", reason: "RATE_LIMITED" },
});

const identityCaptureLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  message: { error: "Too many attempts. Try again later.", reason: "RATE_LIMITED" },
});

const IDENTITY_CAPTURE_UNAVAILABLE = {
  error: "Photo records are not available right now. You can still open your result.",
  code: "IDENTITY_CAPTURE_UNAVAILABLE",
};

/**
 * Opens the accountability record for a fresh grant. Never blocks the unlock: when the table or
 * the evidence store is missing the patient is told "unavailable" and is not asked for a photo.
 */
async function requestIdentityCapture(
  req: Request,
  grant: ResultGrant,
  patientHisId: string,
  result: Pick<ResultRow, "id" | "category" | "originalFileName">,
): Promise<"requested" | "unavailable"> {
  try {
    if (!(await identityCapturesRepo.schemaReady())) return "unavailable";
    identityCaptureStore.root();
    await identityCapturesRepo.recordUnlock({
      grantId: grant.grantId,
      patientId: grant.patientId,
      patientHisId,
      resultId: result.id,
      resultLabel: `${resultCategoryLabel(result.category)} · ${result.originalFileName}`,
      sessionPublicId: grant.sessionPublicId,
      ipAddress: clientIp(req),
      userAgent: clientUserAgent(req),
    });
    return "requested";
  } catch (err) {
    logger.error({ err, grantId: grant.grantId }, "identity_capture_request_failed");
    return "unavailable";
  }
}

/** The capture endpoints are authorised by the unlock grant itself, checked before the body is read. */
function requireResultGrant(req: Request, res: Response, next: NextFunction): void {
  const resultId = Number(req.params.id);
  if (!Number.isInteger(resultId) || resultId <= 0) {
    res.status(400).json({ error: "Invalid result id" });
    return;
  }
  const access = authorizePortalResultGrant(req, resultId, req.portalUser!);
  if (!access.ok) {
    res.status(403).json({ error: access.error, code: access.code });
    return;
  }
  res.locals.resultGrant = access.grant;
  next();
}

function captureBody(req: Request, res: Response, next: NextFunction): void {
  const maxBytes = identityCaptureMaxBytes();
  express.raw({ type: "image/jpeg", limit: maxBytes })(req, res, (err?: unknown) => {
    if (err) {
      res.status(400).json({ error: `The photo must be a JPEG of at most ${maxBytes} bytes.`, code: "INVALID_CAPTURE" });
      return;
    }
    next();
  });
}

/**
 * Step 1: HIS identity verification only. Returns registration token for new accounts.
 */
router.post("/portal/verify-identity", identityVerifyLimiter, async (req, res): Promise<void> => {
  const parsed = parseVerifyIdentityBody(req.body);
  if (!parsed) {
    res.status(400).json({ error: GENERIC_VERIFY_MESSAGE });
    return;
  }

  const result = await verifyIdentityForRegistration(parsed);

  if (!result.ok) {
    if (result.kind === "his_unavailable") {
      await logAuditBestEffort({
        action: "access_denied",
        req,
        details: JSON.stringify({
          source: "LiveDB_ACE",
          operation: "patient_identity_verification",
          result: "unavailable",
        }),
      });
      res.status(503).json({ error: HIS_UNAVAILABLE_MESSAGE });
      return;
    }
    await logAuditBestEffort({
      action: "access_denied",
      req,
      details: JSON.stringify({
        source: "LiveDB_ACE",
        operation: "patient_identity_verification",
        result: "failed",
      }),
    });
    res.status(401).json({ error: GENERIC_VERIFY_MESSAGE });
    return;
  }

  await logAuditBestEffort({
    action: "view",
    req,
    patientHisId: result.isNewPortalAccount ? result.hospital.patientHisId : undefined,
    details: JSON.stringify({
      source: "LiveDB_ACE",
      operation: "patient_identity_verification",
      result: "success",
      isNewPortalAccount: result.isNewPortalAccount,
    }),
  });

  if (result.isNewPortalAccount) {
    res.json({
      verified: true,
      isNewPortalAccount: true,
      registrationToken: result.registrationToken,
    });
    return;
  }

  if (result.needsPortalActivation === true && typeof result.registrationToken === "string") {
    res.json({
      verified: true,
      isNewPortalAccount: false,
      needsPortalActivation: true,
      registrationToken: result.registrationToken,
    });
    return;
  }

  res.json({
    verified: true,
    isNewPortalAccount: false,
  });
});

/**
 * Step 2: Create portal account after HIS verification (registration token + patient email).
 */
router.post("/portal/register", identityVerifyLimiter, async (req, res): Promise<void> => {
  const parsed = parseRegisterPortalAccountBody(req.body);
  if (!parsed) {
    res.status(400).json({ error: "Invalid registration information." });
    return;
  }

  const result = await registerPortalAccount(parsed);

  if (!result.ok) {
    await logAuditBestEffort({
      action: "access_denied",
      req,
      details: JSON.stringify({
        source: "ACE_ResultsPortal",
        operation: "portal_account_registration",
        result: "failed",
        reason: result.kind,
      }),
    });

    if (result.kind === "email_taken") {
      res.status(409).json({ error: "That email address is not available." });
      return;
    }
    if (result.kind === "account_exists") {
      res.status(409).json({ error: "Your hospital record is already registered." });
      return;
    }
    if (result.kind === "invalid_token") {
      res.status(401).json({ error: "Registration verification has expired. Please verify your hospital record again." });
      return;
    }
    if (result.kind === "validation") {
      res.status(400).json({ error: PORTAL_PASSWORD_REQUIREMENTS_MSG });
      return;
    }
    res.status(503).json({ error: HIS_UNAVAILABLE_MESSAGE });
    return;
  }

  await logAudit({
    action: "edit",
    req,
    patientHisId: result.patient.patientHisId,
    details: JSON.stringify({
      source: "ACE_ResultsPortal",
      operation: "portal_account_registration",
      result: "success",
    }),
  });

  res.json({
    created: true,
    activated: result.activated === true,
    ...(typeof result.accessCode === "string" ? { accessCode: result.accessCode } : {}),
    patient: {
      id: result.patient.id,
      patientHisId: result.patient.patientHisId,
      firstName: result.patient.firstName,
      middleName: result.patient.middleName ?? null,
      lastName: result.patient.lastName,
      dateOfBirth: result.patient.dateOfBirth,
    },
  });
});

router.post("/portal/recover/request", identityVerifyLimiter, async (req, res): Promise<void> => {
  const result = await requestPasswordRecovery(req.body);

  if (!result.ok) {
    if (result.kind === "his_unavailable") {
      res.status(503).json({ error: HIS_UNAVAILABLE_MESSAGE });
      return;
    }
    if (result.kind === "email_unavailable") {
      res.status(503).json({ error: EMAIL_UNAVAILABLE_MESSAGE });
      return;
    }
    await logAuditBestEffort({
      action: "access_denied",
      req,
      details: JSON.stringify({
        source: "LiveDB_ACE",
        operation: "portal_password_recovery",
        result: "failed",
      }),
    });
    res.status(401).json({ error: GENERIC_VERIFY_MESSAGE });
    return;
  }

  await logAuditBestEffort({
    action: "view",
    req,
    details: JSON.stringify({
      source: "ACE_ResultsPortal",
      operation: "portal_password_recovery",
      result: "requested",
      kind: result.kind === "no_portal_account" ? "generic" : result.kind,
    }),
  });

  // Do not reveal whether a portal account exists for a verified HIS identity.
  if (result.kind === "no_portal_account") {
    res.json({ message: RECOVERY_REQUEST_MESSAGE });
    return;
  }

  if (result.kind === "assisted_recovery") {
    res.json({
      assistedRecovery: true,
      message: ASSISTED_RECOVERY_MESSAGE,
    });
    return;
  }

  res.json({
    recoveryToken: result.recoveryToken,
    maskedEmail: result.maskedEmail,
    message: "A verification code has been sent to your registered portal email.",
  });
});

router.post("/portal/recover/verify", identityVerifyLimiter, async (req, res): Promise<void> => {
  const result = verifyPasswordRecoveryOtp(req.body);
  if (!result.ok) {
    await logAuditBestEffort({
      action: "access_denied",
      req,
      details: JSON.stringify({
        source: "ACE_ResultsPortal",
        operation: "portal_password_recovery",
        result: "otp_failed",
        reason: result.kind,
      }),
    });
    if (result.kind === "invalid_token") {
      res.status(401).json({ error: "Recovery verification has expired. Please start again." });
      return;
    }
    res.status(401).json({ error: "Invalid verification code." });
    return;
  }
  res.json({ verified: true });
});

router.post("/portal/recover/confirm", identityVerifyLimiter, async (req, res): Promise<void> => {
  const result = await confirmPasswordRecovery(req.body);

  if (!result.ok) {
    await logAuditBestEffort({
      action: "access_denied",
      req,
      details: JSON.stringify({
        source: "ACE_ResultsPortal",
        operation: "portal_password_recovery",
        result: "confirm_failed",
        reason: result.kind,
      }),
    });

    if (result.kind === "email_unavailable") {
      res.status(503).json({ error: EMAIL_UNAVAILABLE_MESSAGE });
      return;
    }
    if (result.kind === "persist_failed") {
      res.status(500).json({
        error: "Unable to complete password recovery. Please try again or contact support.",
      });
      return;
    }
    if (result.kind === "invalid_token" || result.kind === "otp_required") {
      res.status(401).json({
        error: result.kind === "otp_required"
          ? "Enter the verification code from your email before setting a password."
          : "Recovery verification has expired. Please start again.",
      });
      return;
    }
    if (result.kind === "invalid_password") {
      res.status(400).json({ error: PORTAL_PASSWORD_REQUIREMENTS_MSG });
      return;
    }
    res.status(401).json({ error: "Invalid verification code." });
    return;
  }

  await logAudit({
    action: "edit",
    req,
    details: JSON.stringify({
      source: "ACE_ResultsPortal",
      operation: "portal_password_recovery",
      result: "success",
    }),
  });

  res.json({
    success: true,
    message: "Your password has been reset. You can now sign in with your new password.",
  });
});

/** Validates a document-specific access code. Requires portal session + resultId. */
router.post("/portal/verify", requirePortalAuth, portalLimiter, async (req, res): Promise<void> => {
  const accessCode = typeof req.body?.accessCode === "string" ? req.body.accessCode.trim() : "";
  const resultId = Number(req.body?.resultId);
  if (!accessCode || accessCode.length > 32) {
    res.status(400).json({ error: RESULTS_ACCESS_INVALID_ERROR });
    return;
  }
  if (!Number.isFinite(resultId) || resultId <= 0) {
    res.status(400).json({ error: "Select a document to unlock." });
    return;
  }

  const patient = await patientsRepo.findPatientById(req.portalUser!.patientId);
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  const portalAccount = await resolveActivePortalAccount(patient);
  if (!portalAccount.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }

  const result = await resultsRepo.findResultById(resultId);
  if (!result || !canPortalAccessResult(result, req.portalUser!.patientId)) {
    res.status(404).json({ error: "Result not found or not yet released" });
    return;
  }
  if (!result.accessCodeHash) {
    res.status(409).json({ error: "This document does not have an access code yet. Contact hospital staff." });
    return;
  }
  const verifyExpiresAt = await resultAccessCodeExpiresAt(result);
  if (verifyExpiresAt && isExpiredAt(verifyExpiresAt)) {
    res.status(403).json({ error: accessCodeExpiredError(verifyExpiresAt), code: "ACCESS_CODE_EXPIRED" });
    return;
  }

  const codeOk = await verifyResultAccessCode(result, accessCode);
  if (!codeOk) {
    await logAuditBestEffort({
      action: "access_denied",
      req,
      patientHisId: patient.patientHisId,
      resultId: result.id,
      details: JSON.stringify({
        source: "ACE_ResultsPortal",
        operation: "portal_result_access",
        result: "failed",
      }),
    });
    res.status(401).json({ error: RESULTS_ACCESS_INVALID_ERROR });
    return;
  }

  const { grant, unlockToken } = issueResultGrant({
    patientId: req.portalUser!.patientId,
    resultId: result.id,
    sessionPublicId: req.portalUser!.sessionPublicId ?? null,
  });

  await logAudit({
    action: "view",
    req,
    patientHisId: patient.patientHisId,
    resultId: result.id,
    details: JSON.stringify({
      source: "ACE_ResultsPortal",
      operation: "portal_result_access",
      result: "success",
      grantId: grant.grantId,
      grantExpiresAt: new Date(grant.expiresAt).toISOString(),
    }),
  });

  const identityCapture = await requestIdentityCapture(req, grant, patient.patientHisId, result);

  res.json({
    unlocked: true,
    resultId: result.id,
    unlockToken,
    expiresAt: new Date(grant.expiresAt).toISOString(),
    identityCapture,
  });
});

/** Stores the photo taken for this grant. One per grant; encrypted at rest; JPEG only. */
router.post(
  "/portal/results/:id/identity-capture",
  requirePortalAuth,
  identityCaptureLimiter,
  requireResultGrant,
  captureBody,
  async (req, res): Promise<void> => {
    const grant = res.locals.resultGrant as ResultGrant;
    if (!(await identityCapturesRepo.schemaReady())) {
      res.status(503).json(IDENTITY_CAPTURE_UNAVAILABLE);
      return;
    }
    const photo = req.body as unknown;
    if (!Buffer.isBuffer(photo) || photo.length === 0 || imageTypeFromMagic(photo) !== "jpeg") {
      res.status(400).json({ error: "The photo must be a JPEG image.", code: "INVALID_CAPTURE" });
      return;
    }
    const pending = await identityCapturesRepo.findByGrantId(grant.grantId);
    if (!pending) {
      res.status(409).json({ error: "This unlock did not ask for a photo.", code: "CAPTURE_NOT_REQUESTED" });
      return;
    }
    if (pending.status !== "pending") {
      res.status(409).json({ error: "A photo or a decline is already recorded for this unlock.", code: "CAPTURE_ALREADY_RECORDED" });
      return;
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    if ((await identityCapturesRepo.countCapturedSince(grant.patientId, since)) >= IDENTITY_CAPTURE_DAILY_LIMIT) {
      res.status(429).json({ error: "Too many photos today. You can still open your result.", code: "CAPTURE_LIMIT" });
      return;
    }

    let stored;
    try {
      stored = identityCaptureStore.store(photo);
    } catch (err) {
      logger.error({ err }, "identity_capture_store_failed");
      res.status(503).json(IDENTITY_CAPTURE_UNAVAILABLE);
      return;
    }
    let recorded = false;
    try {
      recorded = await identityCapturesRepo.resolvePending({
        grantId: grant.grantId,
        status: "captured",
        declineReason: null,
        fileKey: stored.fileKey,
        sha256: stored.sha256,
        sizeBytes: stored.sizeBytes,
        ipAddress: clientIp(req),
        userAgent: clientUserAgent(req),
      });
    } finally {
      if (!recorded) identityCaptureStore.remove(stored.fileKey);
    }
    if (!recorded) {
      res.status(409).json({ error: "A photo or a decline is already recorded for this unlock.", code: "CAPTURE_ALREADY_RECORDED" });
      return;
    }

    await logAudit({
      action: "identity_capture",
      req,
      userId: req.portalUser!.userId ?? null,
      patientHisId: req.portalUser!.patientHisId,
      resultId: grant.resultId,
      details: JSON.stringify({
        source: "ACE_ResultsPortal",
        operation: "result_open_photo",
        grantId: grant.grantId,
        sha256: stored.sha256,
        sizeBytes: stored.sizeBytes,
      }),
    });
    res.status(201).json({ recorded: "captured" });
  },
);

/** Records that the patient did not provide a photo, and why. Viewing is never blocked. */
router.post(
  "/portal/results/:id/identity-capture/decline",
  requirePortalAuth,
  identityCaptureLimiter,
  requireResultGrant,
  async (req, res): Promise<void> => {
    const grant = res.locals.resultGrant as ResultGrant;
    const reason = parseDeclineReason(req.body?.reason);
    if (!reason) {
      res.status(400).json({ error: "A valid decline reason is required." });
      return;
    }
    if (!(await identityCapturesRepo.schemaReady())) {
      res.status(503).json(IDENTITY_CAPTURE_UNAVAILABLE);
      return;
    }
    const recorded = await identityCapturesRepo.resolvePending({
      grantId: grant.grantId,
      status: "declined",
      declineReason: reason,
      fileKey: null,
      sha256: null,
      sizeBytes: null,
      ipAddress: clientIp(req),
      userAgent: clientUserAgent(req),
    });
    if (!recorded) {
      res.status(409).json({ error: "A photo or a decline is already recorded for this unlock.", code: "CAPTURE_ALREADY_RECORDED" });
      return;
    }
    await logAudit({
      action: "identity_capture_declined",
      req,
      userId: req.portalUser!.userId ?? null,
      patientHisId: req.portalUser!.patientHisId,
      resultId: grant.resultId,
      details: JSON.stringify({
        source: "ACE_ResultsPortal",
        operation: "result_open_photo",
        grantId: grant.grantId,
        reason,
      }),
    });
    res.json({ recorded: "declined" });
  },
);

/** Drops every unlock grant this sign-in session holds (idle re-lock in the portal). */
router.post("/portal/results/lock", requirePortalAuth, async (req, res): Promise<void> => {
  const sid = req.portalUser!.sessionPublicId;
  const revoked = sid
    ? revokeResultGrantsForSession(sid)
    : revokeResultGrantsForPatient(req.portalUser!.patientId);
  res.json({ locked: true, revoked });
});

/** @deprecated Prefer POST /portal/verify with resultId. */
router.post("/portal/results/unlock", requirePortalAuth, portalLimiter, async (req, res): Promise<void> => {
  res.status(400).json({ error: "Select a document and use the document unlock flow." });
});

/** Patient portal login — Hospital Patient ID (or username) + password. */
router.post("/portal/login", portalLimiter, async (req, res): Promise<void> => {
  const identifier = typeof req.body?.identifier === "string" ? req.body.identifier.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const lastName = typeof req.body?.lastName === "string" ? req.body.lastName.trim() : "";

  const deny = async () => {
    await logAuditBestEffort({ action: "access_denied", req, details: "Failed portal login" });
    res.status(401).json({ error: "Invalid credentials" });
  };

  if (!identifier || !password || !lastName) {
    await deny();
    return;
  }

  const resolved = await resolvePortalPatientForLogin(identifier);

  if (!resolved || resolved.portalUserId == null) {
    await deny();
    return;
  }

  const portalAccount = await resolveActivePortalAccount(resolved.patient);
  if (!portalAccount.ok) {
    await deny();
    return;
  }

  if (resolved.patient.lastName.toLowerCase() !== lastName.toLowerCase()) {
    await deny();
    return;
  }

  if (portalAccount.user.lockedUntil && portalAccount.user.lockedUntil > new Date()) {
    res.status(403).json({ error: "Account locked. Try again later." });
    return;
  }

  const valid = await comparePassword(password, resolved.passwordHash);
  if (!valid) {
    const attempts = (portalAccount.user.failedLoginAttempts ?? 0) + 1;
    const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
    await usersRepo.recordFailedLogin(portalAccount.user.id, attempts, lockedUntil);
    await deny();
    return;
  }

  if (isTemporaryPasswordExpired(portalAccount.user)) {
    await deny();
    return;
  }

  await usersRepo.recordSuccessfulLogin(portalAccount.user.id);

  await logAudit({
    action: "login",
    req,
    userId: portalAccount.user.id,
    patientHisId: resolved.patient.patientHisId,
    details: "portal_login_succeeded",
  });

  const issued = await issueAuthSession({
    userId: portalAccount.user.id,
    portal: "patient",
    origin: requestSessionOrigin(req),
  });
  const sessionToken = signPortalToken({
    patientId: resolved.patient.id,
    patientHisId: resolved.patient.patientHisId,
    sid: issued.publicId,
  });

  const mustChangePassword = isForcedPasswordChangeRequired(portalAccount.user);

  expireLegacyRefreshCookie(res, req.cookies?.[REFRESH_COOKIE_NAME]);
  res.cookie(sessionRefreshCookieName(issued.publicId), issued.refreshSecret, refreshCookieOptions());
  res.json({
    sessionPublicId: issued.publicId,
    sessionToken,
    mustChangePassword,
    patient: {
      id: resolved.patient.id,
      patientHisId: resolved.patient.patientHisId,
      firstName: resolved.patient.firstName,
      lastName: resolved.patient.lastName,
      middleName: resolved.patient.middleName ?? null,
    },
  });
});

router.post("/portal/change-password", requirePortalAuth, portalLimiter, async (req, res): Promise<void> => {
  const portalUserId = req.portalUser?.userId;
  if (portalUserId == null) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "Current password and new password are required." });
    return;
  }

  const result = await completeForcedPasswordChange({
    portalUserId,
    currentPassword,
    newPassword,
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  await logAudit({
    action: "edit",
    req,
    userId: portalUserId,
    patientHisId: req.portalUser!.patientHisId,
    details: "portal_forced_password_change_completed",
  });

  // Caller must sign in again; previous sessions were revoked.
  res.json({
    success: true,
    message: "Password updated. Sign in again with your new password.",
  });
});

const NOTIFICATIONS_SCHEMA_MSG =
  "Notifications schema is not installed. Run docs/migration/sql/007_create_notifications_messaging.sql against ACE_ResultsPortal.";

function formatPortalNotification(n: {
  id: number;
  type: string;
  title: string;
  body: string;
  entityType: string | null;
  entityId: number | null;
  priority: string;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
  expiresAt: Date | null;
}) {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    entityType: n.entityType,
    entityId: n.entityId,
    priority: n.priority,
    isRead: n.isRead,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    createdAt: n.createdAt.toISOString(),
    expiresAt: n.expiresAt ? n.expiresAt.toISOString() : null,
  };
}

/** Resolve authenticated portal JWT → patients.portal_user_id → users.id (active patient). */
async function resolvePortalNotificationRecipient(
  patientId: number,
  patientHisId: string,
): Promise<{ ok: true; recipientUserId: number } | { ok: false }> {
  const patient =
    (Number.isFinite(patientId) ? await patientsRepo.findPatientById(patientId) : undefined) ??
    (await patientsRepo.findPatientByHisId(patientHisId));
  if (!patient) return { ok: false };
  const account = await resolveActivePortalAccount(patient);
  if (!account.ok) return { ok: false };
  return { ok: true, recipientUserId: account.user.id };
}

/**
 * This patient's own announcements that they have not closed yet. The
 * recipient is resolved from the portal session, never from the request.
 */
router.get("/portal/announcements/pending", requirePortalAuth, async (req, res): Promise<void> => {
  const resolved = await resolvePortalNotificationRecipient(
    Number(req.portalUser!.patientId),
    req.portalUser!.patientHisId,
  );
  if (!resolved.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.json({ announcements: [] });
    return;
  }
  res.json({
    announcements: await announcementsRepo.listPendingAnnouncements(resolved.recipientUserId),
  });
});

router.get("/portal/notifications", requirePortalAuth, async (req, res): Promise<void> => {
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: NOTIFICATIONS_SCHEMA_MSG });
    return;
  }
  const resolved = await resolvePortalNotificationRecipient(
    Number(req.portalUser!.patientId),
    req.portalUser!.patientHisId,
  );
  if (!resolved.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
  const unreadOnly =
    String(req.query.unreadOnly ?? "") === "1" || String(req.query.unreadOnly ?? "") === "true";
  const result = await notificationsRepo.listNotificationsForUser(resolved.recipientUserId, {
    page,
    limit,
    unreadOnly,
  });
  res.json({
    data: result.data.map(formatPortalNotification),
    total: result.total,
    page,
    limit,
  });
});

router.get("/portal/notifications/unread-count", requirePortalAuth, async (req, res): Promise<void> => {
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.json({ count: 0 });
    return;
  }
  const resolved = await resolvePortalNotificationRecipient(
    Number(req.portalUser!.patientId),
    req.portalUser!.patientHisId,
  );
  if (!resolved.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  const count = await notificationsRepo.countUnread(resolved.recipientUserId);
  res.json({ count });
});

router.post("/portal/notifications/:id/read", requirePortalAuth, async (req, res): Promise<void> => {
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: NOTIFICATIONS_SCHEMA_MSG });
    return;
  }
  const resolved = await resolvePortalNotificationRecipient(
    Number(req.portalUser!.patientId),
    req.portalUser!.patientHisId,
  );
  if (!resolved.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  if (!id) {
    res.status(400).json({ error: "Invalid notification id" });
    return;
  }
  const existing = await notificationsRepo.findNotificationForUser(id, resolved.recipientUserId);
  if (!existing) {
    await denyAccess(req, res, {
      error: "Forbidden",
      details: "Unauthorized attempt to mark another user's notification read",
      patientHisId: req.portalUser!.patientHisId,
    });
    return;
  }
  const updated = await notificationsRepo.markRead(id, resolved.recipientUserId);
  res.json(formatPortalNotification(updated!));
});

router.post("/portal/notifications/read-all", requirePortalAuth, async (req, res): Promise<void> => {
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: NOTIFICATIONS_SCHEMA_MSG });
    return;
  }
  const resolved = await resolvePortalNotificationRecipient(
    Number(req.portalUser!.patientId),
    req.portalUser!.patientHisId,
  );
  if (!resolved.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }
  const updated = await notificationsRepo.markAllRead(resolved.recipientUserId);
  res.json({ updated });
});

router.get("/portal/overview", requirePortalAuth, async (req, res): Promise<void> => {
  void req.query?.patientId;

  const resolved = await resolvePortalProfilePatient(Number(req.portalUser!.patientId));
  if (!resolved.ok) {
    res.status(resolved.reason === "inactive" ? 401 : 404).json({
      error:
        resolved.reason === "inactive"
          ? "Invalid or expired portal session"
          : "Patient not found",
    });
    return;
  }
  const { patient } = resolved;

  const assigned = await listPortalAssignedDoctors(patient.id);
  const formatted = formatPatient(
    patient,
    0,
    assigned.map((doctor) => ({ id: doctor.id, name: doctor.name })),
  );

  let appointments = buildPortalAppointmentsPayload({ ok: false, reason: "unconfigured" });
  try {
    const apptResult = await schedulerAppointmentsRepo.findPatientAppointments(
      patient.patientHisId,
      hospitalTodayIso(),
    );
    appointments = buildPortalAppointmentsPayload(apptResult);
  } catch (err) {
    logger.warn({ err }, "portal_appointments_load_failed");
    appointments = buildPortalAppointmentsPayload({ ok: false, reason: "unavailable" });
  }

  res.json({
    patient: {
      id: formatted.id,
      patientHisId: formatted.patientHisId,
      firstName: formatted.firstName,
      lastName: formatted.lastName,
      middleName: formatted.middleName,
      dateOfBirth: formatted.dateOfBirth,
      mobileNumber: formatted.mobileNumber,
      email: formatted.email,
    },
    assignedDoctors: assigned,
    appointments,
  });
});

/**
 * Unified care history (appointments + released results + prescriptions).
 * Identity from portal JWT only. Each source is isolated — one failure does not clear others.
 */
router.get("/portal/care-history", requirePortalAuth, async (req, res): Promise<void> => {
  void req.query?.patientId;
  void req.body?.patientId;

  const jwtPatientId = Number(req.portalUser!.patientId);
  const resolved = await resolvePortalProfilePatient(jwtPatientId);
  if (!resolved.ok) {
    res.status(resolved.reason === "inactive" ? 401 : 404).json({
      error:
        resolved.reason === "inactive"
          ? "Invalid or expired portal session"
          : "Patient not found",
    });
    return;
  }
  const { patient } = resolved;

  const sources: CareHistorySources = {
    appointments: { status: "unconfigured", message: "Appointment information is temporarily unavailable." },
    results: { status: "ok" },
    prescriptions: { status: "ok" },
  };

  let appointmentBundle:
    | {
        ok: true;
        recentPast: SchedulerAppointmentRow[];
        today: SchedulerAppointmentRow[];
        next: SchedulerAppointmentRow | null;
      }
    | { ok: false; reason: "unconfigured" | "unavailable" } = {
    ok: false,
    reason: "unconfigured",
  };

  let results: ResultRow[] = [];
  let prescriptions: PrescriptionWithItems[] = [];

  const [apptSettled, resultsSettled, rxSettled] = await Promise.allSettled([
    schedulerAppointmentsRepo.findCareTimelineAppointments(
      patient.patientHisId,
      hospitalTodayIso(),
    ),
    resultsRepo.listResultsForPatient(jwtPatientId, { status: "released" }),
    (async () => {
      if (!(await prescriptionsRepo.schemaReady())) {
        return { kind: "unconfigured" as const, rows: [] };
      }
      const rows = await prescriptionsRepo.listPrescriptionsForPatient(jwtPatientId);
      return { kind: "ok" as const, rows };
    })(),
  ]);

  if (apptSettled.status === "fulfilled") {
    appointmentBundle = apptSettled.value;
    sources.appointments = appointmentsSourceFromResult(apptSettled.value);
  } else {
    logger.warn({ err: apptSettled.reason }, "portal_care_history_appointments_failed");
    appointmentBundle = { ok: false, reason: "unavailable" };
    sources.appointments = appointmentsSourceFromResult(appointmentBundle);
  }

  if (resultsSettled.status === "fulfilled") {
    results = resultsSettled.value.slice(0, CARE_HISTORY_SOURCE_LIMIT);
    sources.results = { status: "ok" };
  } else {
    logger.warn({ err: resultsSettled.reason }, "portal_care_history_results_failed");
    sources.results = {
      status: "unavailable",
      message: "Result history is temporarily unavailable.",
    };
  }

  if (rxSettled.status === "fulfilled") {
    if (rxSettled.value.kind === "unconfigured") {
      sources.prescriptions = {
        status: "unconfigured",
        message: "Prescription information is temporarily unavailable.",
      };
      prescriptions = [];
    } else {
      prescriptions = rxSettled.value.rows.slice(0, CARE_HISTORY_SOURCE_LIMIT);
      sources.prescriptions = { status: "ok" };
    }
  } else {
    logger.warn({ err: rxSettled.reason }, "portal_care_history_prescriptions_failed");
    sources.prescriptions = {
      status: "unavailable",
      message: "Prescription information is temporarily unavailable.",
    };
  }

  const payload: CareHistoryPayload = {
    events: buildCareHistoryEvents({
      jwtPatientId,
      appointments: appointmentBundle,
      results,
      prescriptions,
    }),
    sources,
  };

  res.json(payload);
});

router.get("/portal/profile", requirePortalAuth, async (req, res): Promise<void> => {
  // JWT.patientId only — ignore any client-supplied patientId.
  void req.query?.patientId;
  void req.body?.patientId;

  const resolved = await resolvePortalProfilePatient(Number(req.portalUser!.patientId));
  if (!resolved.ok) {
    res.status(resolved.reason === "inactive" ? 401 : 404).json({
      error:
        resolved.reason === "inactive"
          ? "Invalid or expired portal session"
          : "Patient not found",
    });
    return;
  }

  res.json(formatPortalProfile(resolved.patient, resolved.portalUser));
});

router.patch("/portal/profile", requirePortalAuth, async (req, res): Promise<void> => {
  // Client must never control which patient record is updated.
  void req.body?.patientId;
  void req.body?.id;
  void req.body?.patientHisId;
  void req.body?.firstName;
  void req.body?.middleName;
  void req.body?.lastName;
  void req.body?.dateOfBirth;
  void req.body?.portalUserId;
  void req.body?.createdById;
  void req.body?.accessCodeHash;

  const result = await updatePortalProfileContact(Number(req.portalUser!.patientId), req.body);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  if (result.emailChanged || result.mobileChanged) {
    await logAudit({
      action: "edit",
      req,
      patientHisId: result.patient.patientHisId,
      details: profileAuditDetails(result.emailChanged, result.mobileChanged),
    });
  }

  res.json(formatPortalProfile(result.patient, result.portalUser));
});

/**
 * List the authenticated patient's released result metadata.
 * Access-code is NOT required to list titles/filenames (locked catalog UI).
 * Document bytes require a live unlock grant on /download (which issues a portal download
 * token bound to that grant); /file then re-checks the grant, ownership and release status.
 */
router.get("/portal/results", requirePortalAuth, async (req, res): Promise<void> => {
  const patient = await patientsRepo.findPatientById(req.portalUser!.patientId);
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  const results = await resultsRepo.listResultsForPatient(req.portalUser!.patientId, {
    status: "released",
  });
  const expiryRules = await loadAccessCodeExpiryRules(results.map((r) => r.id));
  const now = new Date();
  res.json(
    results.map((r) => {
      const codeExpiresAt = accessCodeExpiresAt(r, expiryRules.get(r.id));
      return {
        id: r.id,
        category: r.category,
        originalFileName: r.originalFileName,
        fileType: r.fileType,
        fileSizeBytes: r.fileSizeBytes ?? 0,
        status: r.status,
        remarks: r.remarks ?? null,
        uploadedAt: r.uploadedAt.toISOString(),
        dateReleased: r.dateReleased ? r.dateReleased.toISOString() : null,
        // Legacy docs without an issued code stay locked until staff issues one.
        locked: true,
        hasAccessCode: Boolean(r.accessCodeHash),
        accessCodeExpiresAt: codeExpiresAt ? codeExpiresAt.toISOString() : null,
        accessCodeExpired: isExpiredAt(codeExpiresAt, now),
      };
    }),
  );
});

router.get("/portal/medications", requirePortalAuth, async (req, res): Promise<void> => {
  const patient = await patientsRepo.findPatientById(req.portalUser!.patientId);
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }
  const portalAccount = await resolveActivePortalAccount(patient);
  if (!portalAccount.ok) {
    await denyAccess(req, res, {
      error: "Portal account is not active",
      details: "Unauthorized portal medications access without active portal account",
    });
    return;
  }

  // Ignore any client-supplied patientId / userId query params.
  if (!(await prescriptionsRepo.schemaReady())) {
    res.status(503).json({
      error:
        "Prescriptions schema is not installed. Run docs/migration/sql/011_create_prescriptions.sql against ACE_ResultsPortal.",
    });
    return;
  }

  const rows = await prescriptionsRepo.listPrescriptionsForPatient(req.portalUser!.patientId);
  res.json(rows.map(formatPrescription));
});

router.get("/portal/medications/:id", requirePortalAuth, async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: "Invalid medication id" });
    return;
  }

  const patient = await patientsRepo.findPatientById(req.portalUser!.patientId);
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }
  const portalAccount = await resolveActivePortalAccount(patient);
  if (!portalAccount.ok) {
    await denyAccess(req, res, {
      error: "Portal account is not active",
      details: "Unauthorized portal medication detail without active portal account",
    });
    return;
  }

  if (!(await prescriptionsRepo.schemaReady())) {
    res.status(503).json({
      error:
        "Prescriptions schema is not installed. Run docs/migration/sql/011_create_prescriptions.sql against ACE_ResultsPortal.",
    });
    return;
  }

  const row = await prescriptionsRepo.findPrescriptionByIdForPatient(id, req.portalUser!.patientId);
  if (!row) {
    // Uniform 404 — do not reveal foreign prescriptions.
    res.status(404).json({ error: "Prescription not found" });
    return;
  }
  res.json(formatPrescription(row));
});

router.get("/portal/results/:id/download", requirePortalAuth, async (req, res): Promise<void> => {
  const params = GetPortalResultDownloadUrlParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const access = authorizePortalResultGrant(req, params.data.id, req.portalUser!);
  if (!access.ok) {
    res.status(403).json({ error: access.error, code: access.code });
    return;
  }

  const patient = await patientsRepo.findPatientById(req.portalUser!.patientId);
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  const result = await resultsRepo.findResultById(params.data.id);
  if (!result || !canPortalAccessResult(result, req.portalUser!.patientId)) {
    res.status(404).json({ error: "Result not found or not yet released", code: "RESULT_UNAVAILABLE" });
    return;
  }
  const codeExpiresAt = await resultAccessCodeExpiresAt(result);
  if (codeExpiresAt && isExpiredAt(codeExpiresAt)) {
    res.status(403).json({ error: accessCodeExpiredError(codeExpiresAt), code: "ACCESS_CODE_EXPIRED" });
    return;
  }

  if (!storedFileExists(result.fileName)) {
    res.status(404).json({ error: FILE_MISSING_ERROR, code: "FILE_MISSING" });
    return;
  }

  const expiresAt = downloadExpiryForGrant(access.grant);
  const token = signPortalDownloadToken(
    { resultId: result.id, subjectId: req.portalUser!.patientId, grantId: access.grant.grantId },
    expiresAt,
  );
  await logAudit({
    action: "download",
    req,
    patientHisId: req.portalUser!.patientHisId,
    resultId: result.id,
    details: JSON.stringify({
      source: "ACE_ResultsPortal",
      operation: "portal_result_download_url",
      grantId: access.grant.grantId,
    }),
  });
  res.json({
    url: `/api/portal/file/${token}`,
    expiresAt: expiresAt.toISOString(),
  });
});

router.get("/portal/file/:token", async (req, res): Promise<void> => {
  const { token } = req.params as { token: string };
  const authorized = authorizePortalFileToken(token);
  if (!authorized) {
    res.status(401).json({ error: DOWNLOAD_TOKEN_INVALID_ERROR, code: "DOWNLOAD_TOKEN_INVALID" });
    return;
  }

  const resultId = authorized.resultId;
  const subjectId = authorized.grant.patientId;
  const result = await resultsRepo.findResultById(resultId);
  if (!result || result.status !== "released") {
    res.status(404).json({ error: "Result not found or not released", code: "RESULT_UNAVAILABLE" });
    return;
  }
  if (!canPortalAccessResult(result, subjectId)) {
    await denyAccess(req, res, {
      error: "Not authorized to download this result",
      details: "Unauthorized attempt to stream portal result via token",
      resultId: result.id,
    });
    return;
  }
  const fileCodeExpiresAt = await resultAccessCodeExpiresAt(result);
  if (fileCodeExpiresAt && isExpiredAt(fileCodeExpiresAt)) {
    res.status(403).json({ error: accessCodeExpiredError(fileCodeExpiresAt), code: "ACCESS_CODE_EXPIRED" });
    return;
  }

  let filePath: string;
  try {
    filePath = getFilePath(result.fileName);
  } catch {
    res.status(400).json({ error: "Invalid file path", code: "INVALID_FILE_PATH" });
    return;
  }
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: FILE_MISSING_ERROR, code: "FILE_MISSING" });
    return;
  }

  const mimeMap: Record<string, string> = {
    pdf: "application/pdf",
    jpeg: "image/jpeg",
    png: "image/png",
  };
  res.setHeader("Content-Type", mimeMap[result.fileType] ?? "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${encodeURIComponent(result.originalFileName)}"`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  fs.createReadStream(filePath).pipe(res);
});

router.post("/portal/change-password", requirePortalAuth, async (req, res): Promise<void> => {
  const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "Current password and new password are required" });
    return;
  }
  if (
    !isValidPortalPassword(newPassword)
  ) {
    res.status(400).json({ error: PORTAL_PASSWORD_REQUIREMENTS_MSG });
    return;
  }

  const resolvedProfile = await resolvePortalProfilePatient(Number(req.portalUser!.patientId));
  if (!resolvedProfile.ok) {
    res.status(resolvedProfile.reason === "inactive" ? 401 : 404).json({
      error:
        resolvedProfile.reason === "inactive"
          ? "Invalid or expired portal session"
          : "Patient not found",
    });
    return;
  }
  const portalAccount = await resolveActivePortalAccount(resolvedProfile.patient);
  if (!portalAccount.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }

  const valid = await comparePassword(currentPassword, portalAccount.user.passwordHash);
  if (!valid) {
    res.status(400).json({ error: "Current password is incorrect" });
    return;
  }

  if (!isValidPortalPassword(newPassword)) {
    res.status(400).json({ error: PORTAL_PASSWORD_REQUIREMENTS_MSG });
    return;
  }

  const nextHash = await hashPassword(newPassword);
  await usersRepo.setUserPassword(portalAccount.user.id, nextHash, false);

  await logAudit({
    action: "edit",
    req,
    patientHisId: resolvedProfile.patient.patientHisId,
    details: "portal_password_changed",
  });
  res.json({ message: "Password changed successfully" });
});

/** Patient requests a new results access code — notifies admins; does not regenerate immediately. */
router.post("/portal/request-access-code", requirePortalAuth, portalLimiter, async (req, res): Promise<void> => {
  const patient = await patientsRepo.findPatientById(req.portalUser!.patientId);
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  const portalAccount = await resolveActivePortalAccount(patient);
  if (!portalAccount.ok) {
    res.status(401).json({ error: "Invalid or expired portal session" });
    return;
  }

  // Optional delivery address chosen by the patient (may differ from the profile email).
  const rawEmail = typeof req.body?.email === "string" ? req.body.email : "";
  const deliveryEmail = rawEmail.trim() ? normalizeRecipientEmail(rawEmail) : null;
  if (deliveryEmail && !isValidRecipientEmail(deliveryEmail)) {
    res.status(400).json({ error: "Enter a valid email address to receive the access code." });
    return;
  }

  // Optional document the request is for; must be this patient's released result.
  let requestedResult: Awaited<ReturnType<typeof resultsRepo.findResultById>> = undefined;
  if (req.body?.resultId != null) {
    const resultId = Number(req.body.resultId);
    if (!Number.isInteger(resultId) || resultId <= 0) {
      res.status(400).json({ error: "Invalid document." });
      return;
    }
    requestedResult = await resultsRepo.findResultById(resultId);
    if (!requestedResult || !canPortalAccessResult(requestedResult, req.portalUser!.patientId)) {
      res.status(404).json({ error: "Result not found or not yet released" });
      return;
    }
  }

  const { patient: updated } = await patientsRepo.recordAccessCodeRequest(patient.id, {
    email: deliveryEmail,
    resultId: requestedResult?.id ?? null,
  });
  if (!updated) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  const patientLabel = `${patient.firstName} ${patient.lastName}`.trim();
  const documentPart = requestedResult ? ` for "${requestedResult.originalFileName}"` : "";
  const deliveryPart = deliveryEmail ? ` Send it to: ${deliveryEmail}.` : "";
  let notified = 0;
  if (await notificationsRepo.messagingSchemaReady()) {
    const adminIds = await notificationsRepo.listActiveAdminUserIds();
    notified = await notificationsRepo.insertNotificationsDeduped(adminIds, {
      type: "access_code_requested",
      title: "Access code requested",
      body: `${patientLabel} (HIS ${patient.patientHisId}) requested a new document access code${documentPart}.${deliveryPart}`,
      entityType: "patient",
      entityId: patient.id,
      priority: "important",
    });
  }

  await logAudit({
    action: "edit",
    req,
    patientHisId: patient.patientHisId,
    details: JSON.stringify({
      source: "ACE_ResultsPortal",
      operation: "portal_access_code_requested",
      result: "success",
      notified,
      resultId: requestedResult?.id ?? null,
      deliveryEmailProvided: Boolean(deliveryEmail),
    }),
  });

  res.json({
    success: true,
    message: deliveryEmail
      ? `Your request was sent to ACE Medical Center Cebu. Staff will issue a new access code and email it to ${deliveryEmail}.`
      : "Your request was sent to ACE Medical Center Cebu. Staff will issue a new access code and email it when ready.",
    requestedAt: updated.accessCodeRequestedAt?.toISOString() ?? new Date().toISOString(),
  });
});

router.post("/portal/logout", requirePortalAuth, async (req, res): Promise<void> => {
  const sid = req.portalUser!.sessionPublicId;
  const userId = req.portalUser!.userId;
  if (!sid || userId == null) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  await authSessionsRepo.revokeByPublicId(sid, userId);
  revokeResultGrantsForSession(sid);
  res.clearCookie(sessionRefreshCookieName(sid), { ...refreshCookieOptions(), maxAge: 0 });
  await logAudit({
    action: "logout",
    req,
    patientHisId: req.portalUser!.patientHisId,
    userId,
    details: "session_logout portal=patient",
  });
  res.json({ message: "Logged out successfully" });
});

export default router;
