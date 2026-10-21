import { ApiError } from "@workspace/api-client-react";

const STORAGE_PREFIX = "ace_portal_results_access_code:";
const LEGACY_SESSION_KEY = "ace_portal_results_access_code";

/** In-memory only. Document codes are never written to browser storage. */
const memoryCodesByResult = new Map<number, string>();
/** Short-lived unlock grants from POST /portal/verify (not plaintext codes). */
const memoryUnlockTokensByResult = new Map<number, string>();
/** @deprecated patient-wide key; cleared on use */
const memoryLegacy = new Map<string, string>();

function currentPatientHisId(): string | null {
  try {
    const patient = JSON.parse(sessionStorage.getItem("ace_portal_patient") || "null") as {
      patientHisId?: string;
    } | null;
    const hisId = patient?.patientHisId?.trim();
    return hisId || null;
  } catch {
    return null;
  }
}

function storageKey(patientHisId?: string | null): string | null {
  const hisId = patientHisId?.trim() || currentPatientHisId();
  return hisId ? `${STORAGE_PREFIX}${hisId}` : null;
}

function forgetPersistedCode(patientHisId?: string | null): void {
  try {
    const key = storageKey(patientHisId);
    if (key) localStorage.removeItem(key);
    sessionStorage.removeItem(LEGACY_SESSION_KEY);
  } catch {
    /* storage may be blocked */
  }
}

export function getStoredPortalResultAccessCode(resultId: number): string | null {
  forgetPersistedCode();
  return memoryCodesByResult.get(resultId) ?? null;
}

export function setStoredPortalResultAccessCode(resultId: number, code: string): void {
  memoryCodesByResult.set(resultId, code.trim());
  forgetPersistedCode();
}

export function getStoredPortalResultUnlockToken(resultId: number): string | null {
  return memoryUnlockTokensByResult.get(resultId) ?? null;
}

export function setStoredPortalResultUnlockToken(resultId: number, token: string): void {
  const trimmed = token.trim();
  if (trimmed) memoryUnlockTokensByResult.set(resultId, trimmed);
}

export function clearStoredPortalResultAccessCode(resultId?: number): void {
  if (resultId != null) {
    memoryCodesByResult.delete(resultId);
    memoryUnlockTokensByResult.delete(resultId);
  } else {
    memoryCodesByResult.clear();
    memoryUnlockTokensByResult.clear();
  }
  forgetPersistedCode();
}

/** @deprecated Patient-wide unlock is retired. */
export function getStoredPortalResultsAccessCode(patientHisId?: string | null): string | null {
  forgetPersistedCode(patientHisId);
  const key = storageKey(patientHisId);
  if (!key) return null;
  return memoryLegacy.get(key) ?? null;
}

/** @deprecated */
export function setStoredPortalResultsAccessCode(code: string, patientHisId?: string | null): void {
  const key = storageKey(patientHisId);
  if (!key) return;
  memoryLegacy.set(key, code.trim());
  forgetPersistedCode(patientHisId);
}

export function clearStoredPortalResultsAccessCode(patientHisId?: string | null): void {
  const key = storageKey(patientHisId);
  if (key) memoryLegacy.delete(key);
  else memoryLegacy.clear();
  memoryCodesByResult.clear();
  memoryUnlockTokensByResult.clear();
  forgetPersistedCode(patientHisId);
}

export function clearStoredPortalResultsAccessCodeOnLock(): void {
  clearStoredPortalResultsAccessCode();
}

export async function unlockPortalResult(
  resultId: number,
  accessCode: string,
): Promise<{ ok: boolean; error?: string; code?: string }> {
  const response = await fetch("/api/portal/verify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionStorage.getItem("ace_portal_token") ?? ""}`,
    },
    body: JSON.stringify({ accessCode: accessCode.trim(), resultId }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    unlocked?: boolean;
    resultId?: number;
    unlockToken?: string;
  };
  if (!response.ok || data.unlocked !== true) {
    return { ok: false, error: data.error ?? "Invalid access code.", code: data.code };
  }
  setStoredPortalResultAccessCode(resultId, accessCode);
  if (typeof data.unlockToken === "string" && data.unlockToken.trim()) {
    setStoredPortalResultUnlockToken(resultId, data.unlockToken);
  }
  return { ok: true };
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
        Authorization: `Bearer ${sessionStorage.getItem("ace_portal_token") ?? ""}`,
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

/** @deprecated Use unlockPortalResult(resultId, code). */
export async function unlockPortalResults(accessCode: string): Promise<{ ok: boolean; error?: string }> {
  void accessCode;
  return { ok: false, error: "Select a document to unlock." };
}

/** Which result's credentials customFetch should prefer when URL parse fails. */
let activeDownloadResultId: number | null = null;

export function beginPortalResultDownload(resultId: number): void {
  activeDownloadResultId = resultId;
}

export function endPortalResultDownload(): void {
  activeDownloadResultId = null;
}

/** Extract result id from portal result download / list URLs. */
export function parsePortalResultIdFromUrl(url: string): number | null {
  const match = url.match(/\/portal\/results\/(\d+)(?:\/|$|\?)/);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export type PortalResultRequestAuth = {
  accessCode: string | null;
  unlockToken: string | null;
};

/**
 * Auth material for the next portal download request.
 * Prefers URL-bound result id so React Query races cannot drop the header
 * when beginPortalResultDownload was cleared early.
 */
export function getPortalResultAuthForRequest(url?: string): PortalResultRequestAuth {
  const fromUrl = url ? parsePortalResultIdFromUrl(url) : null;
  const resultId = fromUrl ?? activeDownloadResultId;
  if (resultId == null) {
    return { accessCode: null, unlockToken: null };
  }
  return {
    accessCode: getStoredPortalResultAccessCode(resultId),
    unlockToken: getStoredPortalResultUnlockToken(resultId),
  };
}

/** @deprecated Prefer getPortalResultAuthForRequest(url). */
export function getPortalAccessCodeForRequest(url?: string): string | null {
  return getPortalResultAuthForRequest(url).accessCode;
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
    description: "Authorization failed or the file is missing. Try unlocking again.",
  };
}
