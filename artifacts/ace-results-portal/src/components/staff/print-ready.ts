import { useEffect, useState } from "react";
import { getResultDownloadUrl } from "@workspace/api-client-react";
import { ACCESS_TOKEN_KEY } from "@/lib/workflow-stability";

export type PrintReadyPurpose = "preview" | "print" | "download";

export type PrintReadyOutcome =
  | { ok: true; blob: Blob }
  | { ok: false; status: number; error?: string };

/**
 * Server-stamped PDF (ACE logo, staff label, the result's real access code on every page).
 * Print and Download must use this — never the unstamped original.
 */
export async function fetchPrintReadyBlob(
  resultId: number,
  purpose: PrintReadyPurpose,
): Promise<PrintReadyOutcome> {
  const token = sessionStorage.getItem(ACCESS_TOKEN_KEY) ?? "";
  const params = new URLSearchParams();
  if (purpose === "download") params.set("download", "1");
  if (purpose === "preview") params.set("purpose", "preview");
  const qs = params.toString();
  const response = await fetch(`/api/results/${resultId}/print-ready${qs ? `?${qs}` : ""}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: "include",
  });
  if (!response.ok) {
    let error: string | undefined;
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body?.error === "string") error = body.error;
    } catch {
      /* ignore non-JSON */
    }
    return { ok: false, status: response.status, error };
  }
  return { ok: true, blob: await response.blob() };
}

export type StaffDocumentPreview = {
  /** URL for the iframe/img; a blob: URL when stamped. */
  url: string | null;
  /** True when the preview shows the stamped (header + access code) PDF. */
  stamped: boolean;
  /** True when no document access code exists yet, so Print/Download are unavailable. */
  missingAccessCode: boolean;
  loading: boolean;
  error: string | null;
};

function withInline(url: string) {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}inline=1`;
}

/**
 * Staff preview shows exactly what will print: the stamped PDF. When the result has no
 * access code yet, it falls back to the original file for viewing only and reports it,
 * so callers can explain why Print/Download are blocked.
 */
export function useStaffDocumentPreview(resultId: number | null | undefined, refreshKey?: unknown) {
  const [state, setState] = useState<StaffDocumentPreview>({
    url: null,
    stamped: false,
    missingAccessCode: false,
    loading: false,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    if (!resultId) {
      setState({ url: null, stamped: false, missingAccessCode: false, loading: false, error: null });
      return;
    }
    setState({ url: null, stamped: false, missingAccessCode: false, loading: true, error: null });

    void (async () => {
      try {
        const outcome = await fetchPrintReadyBlob(resultId, "preview");
        if (cancelled) return;
        if (outcome.ok) {
          objectUrl = URL.createObjectURL(outcome.blob);
          setState({ url: objectUrl, stamped: true, missingAccessCode: false, loading: false, error: null });
          return;
        }
        if (outcome.status === 401 || outcome.status === 403) {
          setState({
            url: null,
            stamped: false,
            missingAccessCode: false,
            loading: false,
            error: "You don't have permission to view this file.",
          });
          return;
        }
        const data = await getResultDownloadUrl(resultId);
        if (cancelled) return;
        setState({
          url: data?.url ? withInline(data.url) : null,
          stamped: false,
          missingAccessCode: outcome.status === 409,
          loading: false,
          error: data?.url ? null : "Preview link unavailable.",
        });
      } catch {
        if (!cancelled) {
          setState({
            url: null,
            stamped: false,
            missingAccessCode: false,
            loading: false,
            error: "You don't have permission to view this file.",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [resultId, refreshKey]);

  return state;
}

/** Opens the stamped PDF in a new tab for printing. */
export function openBlobForPrint(blob: Blob): boolean {
  const objectUrl = URL.createObjectURL(blob);
  const win = window.open(objectUrl, "_blank");
  if (!win) {
    URL.revokeObjectURL(objectUrl);
    return false;
  }
  win.focus();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  return true;
}

export function downloadBlob(blob: Blob, originalFileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = `ACE-${originalFileName.replace(/\.[^.]+$/, "")}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

/**
 * The browser's own PDF toolbar prints the file without going through the API, so a
 * handover made from it never closes the patient's Get Result appointment. Staff
 * viewers hide that toolbar and keep only the app's Print / Download buttons.
 */
export function staffPdfViewerSrc(url: string): string {
  return `${url}#toolbar=0&navpanes=0&view=FitH`;
}
