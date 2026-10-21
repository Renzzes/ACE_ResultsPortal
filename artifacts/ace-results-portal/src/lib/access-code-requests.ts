import { customFetch } from "@workspace/api-client-react";

/** A patient's open "Forgot Access Code" request (from the patient portal). */
export type AccessCodeRequest = {
  requested: boolean;
  requestedAt: string | null;
  /** Address the patient asked the new code to be sent to (may differ from profile email). */
  email: string | null;
  /** Document the request is for, when known. */
  resultId: number | null;
  profileEmail: string | null;
};

export function fetchAccessCodeRequest(patientId: number) {
  return customFetch<AccessCodeRequest>(`/api/patients/${patientId}/access-code-request`);
}

/**
 * Recipient to pre-fill when issuing a document's code: the email the patient asked for
 * (when the request is for this document or unspecified), otherwise the email on file.
 */
export function defaultCodeRecipient(
  request: AccessCodeRequest | undefined,
  resultId: number,
  profileEmail: string | null | undefined,
): string {
  if (request?.requested && request.email && (request.resultId == null || request.resultId === resultId)) {
    return request.email;
  }
  return profileEmail?.trim() ?? request?.profileEmail ?? "";
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Issues a new code for one document (old code for that document stops working) and emails it. */
export async function regenerateDocumentAccessCode(resultId: number, email: string) {
  return customFetch<{ accessCodeEmail?: { emailedToMasked?: string } }>(
    `/api/results/${resultId}/regenerate-access-code`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim() }),
    },
  );
}

/** Readable API error message from customFetch failures. */
export function apiErrorMessage(err: unknown, fallback: string): string {
  const e = err as { data?: { error?: unknown }; message?: unknown };
  if (typeof e?.data?.error === "string" && e.data.error.trim()) return e.data.error;
  return fallback;
}
