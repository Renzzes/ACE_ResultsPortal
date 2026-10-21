import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getListPatientResultsStaffQueryKey,
  useListPatientResultsStaff,
} from "@workspace/api-client-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import {
  apiErrorMessage,
  defaultCodeRecipient,
  fetchAccessCodeRequest,
  isValidEmail,
  regenerateDocumentAccessCode,
} from "@/lib/access-code-requests";
import { FileText, Mail } from "lucide-react";

const CATEGORY_LABELS: Record<string, string> = {
  laboratory: "Laboratory",
  radiology: "Radiology",
  ultrasound: "Ultrasound",
  ct_scan: "CT Scan",
  mri: "MRI",
  ecg: "ECG",
  echo_2d: "2D Echo",
  rehabilitation: "Rehabilitation",
  other: "Other Diagnostics",
};

function formatDate(value?: string | null) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
}

export type DocumentCodesPatient = {
  id: number;
  firstName: string;
  lastName: string;
  patientHisId: string;
  email?: string | null;
};

/**
 * Admin: issue and email per-document access codes without leaving the admin portal.
 * Pre-fills the address the patient asked for in "Forgot Access Code".
 */
export function DocumentAccessCodesDialog({
  patient,
  onOpenChange,
}: {
  patient: DocumentCodesPatient | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const patientId = patient?.id ?? 0;
  const open = patient != null;

  const resultsQuery = useListPatientResultsStaff(patientId, {
    query: { queryKey: getListPatientResultsStaffQueryKey(patientId), enabled: open },
  });
  const requestQuery = useQuery({
    queryKey: ["patient-access-code-request", patientId],
    queryFn: () => fetchAccessCodeRequest(patientId),
    enabled: open,
  });

  const [recipient, setRecipient] = useState("");
  const [recipientTouched, setRecipientTouched] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [sendingId, setSendingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const request = requestQuery.data;
  const results = resultsQuery.data ?? [];
  const requestedResultId = request?.requested ? request.resultId : null;

  useEffect(() => {
    if (!open) {
      setRecipientTouched(false);
      setConfirmId(null);
      setError(null);
      return;
    }
    if (!recipientTouched) {
      const target = requestedResultId ?? results[0]?.id ?? 0;
      setRecipient(defaultCodeRecipient(request, target, patient?.email ?? null));
    }
  }, [open, request, requestedResultId, results, patient?.email, recipientTouched]);

  async function issue(resultId: number, fileName: string) {
    const email = recipient.trim();
    if (!isValidEmail(email)) {
      setError("Enter a valid email address to send the code to.");
      return;
    }
    setSendingId(resultId);
    setError(null);
    try {
      await regenerateDocumentAccessCode(resultId, email);
      toast({
        title: "Access code issued & emailed",
        description: `New code for ${fileName} sent to ${email}. The previous code for this document no longer works.`,
      });
      setConfirmId(null);
      void resultsQuery.refetch();
      void requestQuery.refetch();
      void queryClient.invalidateQueries({ queryKey: ["admin-patient-accounts"] });
    } catch (err) {
      setError(apiErrorMessage(err, "Could not issue the access code. Try again."));
    } finally {
      setSendingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[min(96vw,40rem)] flex-col gap-0 overflow-hidden p-0 sm:rounded-2xl">
        <DialogHeader className="border-b border-[#E6ECE8] px-5 py-4 text-left">
          <DialogTitle className="text-[#153D2B]">Document access codes</DialogTitle>
          <DialogDescription className="text-[#64706A]">
            {patient ? `${patient.firstName} ${patient.lastName} · HIS ${patient.patientHisId}` : null}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 overflow-y-auto px-5 py-4">
          {request?.requested ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950" role="status">
              <p className="font-semibold">Patient requested a new access code</p>
              <p className="mt-0.5 text-amber-900/90">
                {formatDate(request.requestedAt) ? `On ${formatDate(request.requestedAt)}` : "Recently"}
                {requestedResultId
                  ? ` for "${results.find((r) => r.id === requestedResultId)?.originalFileName ?? "a document"}"`
                  : ""}
                {request.email ? ` — send it to ${request.email}.` : "."}
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="admin-code-recipient" className="text-sm font-semibold text-[#17221D]">
              Send codes to
            </Label>
            <Input
              id="admin-code-recipient"
              type="email"
              value={recipient}
              onChange={(e) => {
                setRecipientTouched(true);
                setRecipient(e.target.value);
              }}
              placeholder="patient@example.com"
              className="h-11 border-[#DDE5E0]"
            />
            <p className="text-xs text-[#64706A]">
              Pre-filled with the address the patient asked for, or the email on file. You can change it.
            </p>
          </div>

          {error ? <p className="text-sm text-red-600">{error}</p> : null}

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#64706A]">Documents</p>
            {resultsQuery.isLoading ? (
              <p className="text-sm text-[#64706A]">Loading documents…</p>
            ) : resultsQuery.isError ? (
              <p className="text-sm text-red-600">Could not load this patient&apos;s documents.</p>
            ) : results.length === 0 ? (
              <p className="text-sm text-[#64706A]">This patient has no documents yet.</p>
            ) : (
              <ul className="divide-y divide-[#E6ECE8] rounded-xl border border-[#E6ECE8]">
                {results.map((r) => {
                  const issuedOn = formatDate(r.accessCodeIssuedAt);
                  const isRequested = requestedResultId === r.id;
                  const confirming = confirmId === r.id;
                  const sending = sendingId === r.id;
                  return (
                    <li key={r.id} className="space-y-2 px-3 py-3">
                      <div className="flex items-start gap-3">
                        <FileText className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#64706A]" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[#17221D]" title={r.originalFileName}>
                            {r.originalFileName}
                          </p>
                          <p className="text-xs text-[#64706A]">
                            {CATEGORY_LABELS[r.category] ?? r.category} · <span className="capitalize">{r.status}</span>
                            {" · "}
                            {r.hasAccessCode ? `Code issued${issuedOn ? ` ${issuedOn}` : ""}` : "No code yet"}
                          </p>
                        </div>
                        {isRequested ? (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                            Requested
                          </span>
                        ) : null}
                      </div>
                      {confirming ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[#F6F4EF] px-3 py-2">
                          <p className="flex-1 text-xs text-[#17221D]">
                            {r.hasAccessCode
                              ? "Issue a new code? The current code for this document stops working."
                              : "Issue the first code for this document?"}
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 gap-1.5 bg-[#2F7D4A] text-white hover:bg-[#25653C]"
                            disabled={sending}
                            onClick={() => void issue(r.id, r.originalFileName)}
                          >
                            <Mail className="h-3.5 w-3.5" />
                            {sending ? "Sending…" : "Confirm & email"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            disabled={sending}
                            onClick={() => setConfirmId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant={isRequested ? "default" : "outline"}
                          className={
                            isRequested
                              ? "h-8 gap-1.5 bg-[#2F7D4A] text-white hover:bg-[#25653C]"
                              : "h-8 gap-1.5 border-[#DDE5E0]"
                          }
                          disabled={sendingId != null}
                          onClick={() => {
                            setError(null);
                            setConfirmId(r.id);
                          }}
                        >
                          <Mail className="h-3.5 w-3.5" />
                          {r.hasAccessCode ? "Issue & email new code" : "Issue & email code"}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
