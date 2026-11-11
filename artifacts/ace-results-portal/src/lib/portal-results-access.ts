import { useSyncExternalStore } from "react";
import { ApiError } from "@workspace/api-client-react";

/**
 * Short-lived document grants held in memory for this tab.
 *
 * The access code typed by the patient is sent once to POST /portal/verify and never kept:
 * only the grant that comes back is held, and only until it expires, the patient goes idle,
 * or the server refuses it. Then the document is locked again and the code prompt returns.
 */

/** Matches the server's grant lifetime; also the inactivity window that drops every grant. */
export const PORTAL_RESULT_IDLE_LOCK_MS = 15 * 60 * 1000;
const IDLE_CHECK_INTERVAL_MS = 30 * 1000;
const PORTAL_TOKEN_KEY = "ace_portal_token";

export type PortalResultLockReason = "expired" | "idle" | "refused" | "closed";

type HeldGrant = { token: string; expiresAt: number };

const grants = new Map<number, HeldGrant>();
const expiryTimers = new Map<number, ReturnType<typeof setTimeout>>();
const lockReasons = new Map<number, PortalResultLockReason>();
const listeners = new Set<() => void>();
let version = 0;
let lastActivityAt = Date.now();

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders the caller whenever a grant is added, expires, or is dropped. */
export function usePortalResultGrants(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

function clearExpiryTimer(resultId: number): void {
  const timer = expiryTimers.get(resultId);
  if (timer !== undefined) clearTimeout(timer);
  expiryTimers.delete(resultId);
}

export function holdPortalResultGrant(resultId: number, token: string, expiresAtIso: string): void {
  const expiresAt = Date.parse(expiresAtIso);
  const trimmed = token.trim();
  if (!trimmed || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return;
  clearExpiryTimer(resultId);
  grants.set(resultId, { token: trimmed, expiresAt });
  lockReasons.delete(resultId);
  expiryTimers.set(
    resultId,
    setTimeout(() => dropPortalResultGrant(resultId, "expired"), expiresAt - Date.now()),
  );
  emit();
}

export function heldPortalResultGrant(resultId: number): HeldGrant | null {
  const grant = grants.get(resultId);
  if (!grant) return null;
  if (grant.expiresAt <= Date.now()) {
    dropPortalResultGrant(resultId, "expired");
    return null;
  }
  return grant;
}

export function hasPortalResultGrant(resultId: number): boolean {
  return heldPortalResultGrant(resultId) !== null;
}

export function dropPortalResultGrant(resultId: number, reason: PortalResultLockReason): void {
  clearExpiryTimer(resultId);
  if (!grants.delete(resultId)) return;
  lockReasons.set(resultId, reason);
  emit();
}

export function dropAllPortalResultGrants(reason: PortalResultLockReason | null): void {
  for (const resultId of [...grants.keys()]) {
    clearExpiryTimer(resultId);
    if (reason) lockReasons.set(resultId, reason);
  }
  if (!reason) lockReasons.clear();
  grants.clear();
  emit();
}

/** Why this document was locked again, read once so the prompt explains it a single time. */
export function takePortalResultLockReason(resultId: number): PortalResultLockReason | null {
  const reason = lockReasons.get(resultId) ?? null;
  lockReasons.delete(resultId);
  return reason;
}

export function portalResultLockNotice(reason: PortalResultLockReason | null): string | null {
  if (reason === "idle") {
    return "Your documents were locked after 15 minutes without activity. Enter the access code again to open this document.";
  }
  if (reason === "expired") {
    return "Your 15-minute access to this document has ended. Enter the access code again to open it.";
  }
  if (reason === "refused") {
    return "Enter the access code again and take the security photo to open this document.";
  }
  return null;
}

/**
 * Short reference burned into the watermark of an open document: the start of the grant id,
 * which Identity review shows next to the photo, IP and device of that unlock.
 */
export function portalResultGrantRef(resultId: number): string {
  const token = heldPortalResultGrant(resultId)?.token;
  try {
    const payload = JSON.parse(atob((token?.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as {
      jti?: unknown;
    };
    return typeof payload.jti === "string" ? payload.jti.slice(0, 8) : "";
  } catch {
    return "";
  }
}

function portalBearer(): string {
  try {
    return sessionStorage.getItem(PORTAL_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export type PortalUnlockOutcome =
  | { ok: true; identityCapture: "requested" | "unavailable" }
  | { ok: false; error?: string; code?: string };

export async function unlockPortalResult(resultId: number, accessCode: string): Promise<PortalUnlockOutcome> {
  const response = await fetch("/api/portal/verify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${portalBearer()}`,
    },
    body: JSON.stringify({ accessCode: accessCode.trim(), resultId }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    unlocked?: boolean;
    unlockToken?: string;
    expiresAt?: string;
    identityCapture?: string;
  };
  if (!response.ok || data.unlocked !== true) {
    return { ok: false, error: data.error ?? "Invalid access code.", code: data.code };
  }
  if (typeof data.unlockToken !== "string" || typeof data.expiresAt !== "string") {
    return { ok: false, error: "The document could not be unlocked. Try again." };
  }
  holdPortalResultGrant(resultId, data.unlockToken, data.expiresAt);
  return { ok: true, identityCapture: data.identityCapture === "requested" ? "requested" : "unavailable" };
}

export type IdentityCaptureDeclineReason =
  | "user_declined"
  | "permission_denied"
  | "no_camera"
  | "insecure_context"
  | "unsupported"
  | "camera_error"
  | "upload_failed";

function grantHeaders(resultId: number): Record<string, string> | null {
  const grant = heldPortalResultGrant(resultId);
  if (!grant) return null;
  return { Authorization: `Bearer ${portalBearer()}`, "X-Portal-Result-Unlock": grant.token };
}

/** What the device reported about where it was when the photo was taken. */
export type CaptureLocationTag =
  | { status: "captured"; latitude: number; longitude: number; accuracy: number; at: string }
  | { status: "denied" | "unavailable" | "timeout" | "unsupported" };

/** Uploads the photo for the current grant. Never throws; false means the upload did not land. */
export async function submitIdentityCapture(
  resultId: number,
  photo: Blob,
  location: CaptureLocationTag,
): Promise<boolean> {
  const headers = grantHeaders(resultId);
  if (!headers) return false;
  try {
    const response = await fetch(`/api/portal/results/${resultId}/identity-capture`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "image/jpeg", "X-Capture-Location": JSON.stringify(location) },
      body: photo,
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Records why no photo was taken. Best effort: viewing never waits on it succeeding. */
export async function declineIdentityCapture(resultId: number, reason: IdentityCaptureDeclineReason): Promise<void> {
  const headers = grantHeaders(resultId);
  if (!headers) return;
  await fetch(`/api/portal/results/${resultId}/identity-capture/decline`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  }).catch(() => undefined);
}

/** Tells the server to drop every grant this session holds. Best effort: grants expire anyway. */
async function lockPortalResultsOnServer(): Promise<void> {
  const bearer = portalBearer();
  if (!bearer) return;
  await fetch("/api/portal/results/lock", {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}` },
  }).catch(() => undefined);
}

/** Closing a document ends its unlock: opening it again needs the code and a new photo. */
export function closePortalResult(resultId: number): void {
  dropPortalResultGrant(resultId, "closed");
  void lockPortalResultsOnServer();
}

export function notePortalActivity(now = Date.now()): void {
  lastActivityAt = now;
}

/** Drops every grant once the patient has been inactive for the full window. */
export function checkPortalResultIdle(now = Date.now()): boolean {
  if (grants.size === 0 || now - lastActivityAt < PORTAL_RESULT_IDLE_LOCK_MS) return false;
  dropAllPortalResultGrants("idle");
  void lockPortalResultsOnServer();
  return true;
}

const ACTIVITY_EVENTS = ["pointerdown", "keydown", "touchstart", "wheel", "scroll"] as const;

/** Starts the idle re-lock for the patient portal; returns the cleanup. */
export function startPortalResultIdleLock(): () => void {
  const onActivity = () => notePortalActivity();
  const onVisibility = () => {
    if (document.visibilityState === "visible") checkPortalResultIdle();
  };
  for (const event of ACTIVITY_EVENTS) {
    window.addEventListener(event, onActivity, { passive: true, capture: true });
  }
  document.addEventListener("visibilitychange", onVisibility);
  const interval = setInterval(() => checkPortalResultIdle(), IDLE_CHECK_INTERVAL_MS);
  notePortalActivity();
  return () => {
    for (const event of ACTIVITY_EVENTS) {
      window.removeEventListener(event, onActivity, { capture: true });
    }
    document.removeEventListener("visibilitychange", onVisibility);
    clearInterval(interval);
  };
}

/** Signs out: drop every grant without a lock notice. */
export function clearPortalResultGrants(): void {
  dropAllPortalResultGrants(null);
}

/**
 * Forgot Access Code: asks staff to issue a new code for this document and email it
 * to the address the patient chose (may differ from the profile email).
 */
export async function requestPortalAccessCode(input: {
  resultId: number | null;
  email: string;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetch("/api/portal/request-access-code", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${portalBearer()}`,
      },
      body: JSON.stringify({
        email: input.email.trim(),
        ...(input.resultId != null ? { resultId: input.resultId } : {}),
      }),
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!response.ok) {
      return { ok: false, message: data.error ?? "Could not send your request. Try again later." };
    }
    return {
      ok: true,
      message: data.message ?? "Your request was sent. Hospital staff will email a new access code when ready.",
    };
  } catch {
    return { ok: false, message: "Could not send your request. Try again later." };
  }
}

/** Which result's grant customFetch should use when the URL carries no result id. */
let activeDownloadResultId: number | null = null;

export function beginPortalResultDownload(resultId: number): void {
  activeDownloadResultId = resultId;
}

export function endPortalResultDownload(): void {
  activeDownloadResultId = null;
}

/** Extract result id from portal result download URLs. */
export function parsePortalResultIdFromUrl(url: string): number | null {
  const match = url.match(/\/portal\/results\/(\d+)(?:\/|$|\?)/);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * Grant for the next portal document request. Prefers the URL-bound result id so React
 * Query races cannot attach another document's grant.
 */
export function getPortalResultGrantForRequest(url?: string): string | null {
  const resultId = (url ? parsePortalResultIdFromUrl(url) : null) ?? activeDownloadResultId;
  if (resultId == null) return null;
  return heldPortalResultGrant(resultId)?.token ?? null;
}

const GRANT_REFUSAL_CODES = new Set(["RESULTS_LOCKED", "UNLOCK_EXPIRED", "DOWNLOAD_TOKEN_INVALID", "CAPTURE_REQUIRED"]);

/**
 * When the server refused the grant, drop it so the page shows the code prompt again.
 * Returns true when the error was such a refusal.
 */
export function relockIfGrantRefused(err: unknown, resultId: number): boolean {
  if (!(err instanceof ApiError)) return false;
  const code = (err.data as { code?: string } | null)?.code;
  if (!code || !GRANT_REFUSAL_CODES.has(code)) return false;
  if (hasPortalResultGrant(resultId)) dropPortalResultGrant(resultId, "refused");
  else lockReasons.set(resultId, "refused");
  return true;
}

export function portalDocumentOpenErrorMessage(err: unknown): {
  title: string;
  description: string;
} {
  if (err instanceof ApiError) {
    const data = err.data as { code?: string; error?: string } | null;
    const code = data?.code;
    if (code === "ACCESS_CODE_EXPIRED") {
      return {
        title: "Access code expired",
        description: data?.error ?? "This document's access code has expired. Request a new code to open it.",
      };
    }
    if (code === "UNLOCK_EXPIRED") {
      return {
        title: "Document locked again",
        description: data?.error ?? "Your access to this document has ended. Enter the access code again.",
      };
    }
    if (err.status === 403 || code === "RESULTS_LOCKED") {
      return {
        title: "Document still locked",
        description: data?.error ?? "Enter the access code for this document, then try again.",
      };
    }
    if (code === "FILE_MISSING" || (err.status === 404 && code === "FILE_MISSING")) {
      return {
        title: "Document file unavailable",
        description: data?.error ?? "The file is missing on the server. Contact hospital staff.",
      };
    }
    if (code === "DOWNLOAD_TOKEN_INVALID" || err.status === 401) {
      return {
        title: "Download link expired",
        description: data?.error ?? "Unlock the document again to open it.",
      };
    }
    if (err.status === 404) {
      return {
        title: "Document unavailable",
        description: data?.error ?? "This result was not found or is not released yet.",
      };
    }
    return {
      title: "Unable to open document",
      description: data?.error ?? "Something went wrong. Try unlocking again.",
    };
  }
  return {
    title: "Unable to open document",
    description: "The document could not be opened. Enter the access code to try again.",
  };
}
