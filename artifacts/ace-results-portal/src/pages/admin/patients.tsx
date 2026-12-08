import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/admin-layout";
import { PasswordDialog } from "@/components/admin/account-dialog";
import { DocumentAccessCodesDialog } from "@/components/admin/document-access-codes-dialog";
import { AdminCard, AdminTable, StatusPill } from "@/components/admin/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  deletePatientAccounts,
  deletePatientRecords,
  fetchAdminPatientAccounts,
} from "@/lib/admin-api";
import { type AdminPatientAccount } from "@/lib/admin-mock-data";
import { AlertTriangle, Eye, FileKey2, KeyRound, Trash2 } from "lucide-react";

const STRONG_PASSWORD = /^(?=.*\d)(?=.*[A-Z])(?=.*[a-z])(?=.*[^A-Za-z0-9]).{8,}$/;
const DELETE_CONFIRM_WORD = "CONFIRM";

async function resetPortalPassword(patientId: number, newPassword: string) {
  const token = sessionStorage.getItem("ace_access_token");
  const response = await fetch(`/api/patients/${patientId}/reset-portal-password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ newPassword }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof body.error === "string" ? body.error : "Could not reset password");
  }
}

function toPatient(row: {
  id: number;
  patientHisId: string;
  firstName: string;
  lastName: string;
  middleName?: string | null;
  email?: string | null;
  mobileNumber?: string | null;
  createdAt: string;
  resultCount?: number;
  accessCodeRequestedAt?: string | null;
  dateOfBirth?: string | null;
  portalActive?: boolean;
}): AdminPatientAccount {
  return {
    id: row.id,
    patientHisId: row.patientHisId,
    firstName: row.firstName,
    lastName: row.lastName,
    middleName: row.middleName ?? null,
    email: row.email ?? "",
    mobileNumber: row.mobileNumber ?? "",
    createdAt: row.createdAt,
    resultCount: row.resultCount ?? 0,
    portalActive: row.portalActive === true,
    accessCodeRequestedAt: row.accessCodeRequestedAt ?? null,
    dateOfBirth: row.dateOfBirth ?? null,
  };
}

function formatDateOfBirth(value?: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  if (!match) return "Not recorded";
  return `${match[2]}/${match[3]}/${match[1]}`;
}

export default function AdminPatientsPage() {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [viewing, setViewing] = useState<AdminPatientAccount | null>(null);
  const [passwordFor, setPasswordFor] = useState<AdminPatientAccount | null>(null);
  const [codesFor, setCodesFor] = useState<AdminPatientAccount | null>(null);
  const [resetting, setResetting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [deleting, setDeleting] = useState<AdminPatientAccount[] | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [cascade, setCascade] = useState(false);
  const [cascadeAck, setCascadeAck] = useState(false);
  const [deletePending, setDeletePending] = useState(false);

  const params = { search: search || undefined, limit: 50 };
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["admin-patient-accounts", params.search, params.limit],
    queryFn: () => fetchAdminPatientAccounts(params),
  });

  const live = useMemo(() => (data?.data ?? []).map(toPatient), [data]);
  const patients = live;

  async function onResetPassword(password: string) {
    if (!passwordFor) return;
    if (!STRONG_PASSWORD.test(password)) {
      toast({
        title: "Password is too weak",
        description: "Use 8+ characters with upper, lower, number, and special character.",
        variant: "destructive",
      });
      return;
    }
    setResetting(true);
    try {
      await resetPortalPassword(passwordFor.id, password);
      toast({ title: `Portal password updated for ${passwordFor.firstName} ${passwordFor.lastName}` });
      setPasswordFor(null);
    } catch (error) {
      toast({
        title: "Could not reset password",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setResetting(false);
    }
  }

  function openDelete(targets: AdminPatientAccount[]) {
    setDeleting(targets);
    setConfirmText("");
    setCascade(false);
    setCascadeAck(false);
  }

  function closeDelete() {
    setDeleting(null);
    setConfirmText("");
    setCascade(false);
    setCascadeAck(false);
  }

  function toggleOne(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) =>
      prev.size === patients.length ? new Set<number>() : new Set(patients.map((p) => p.id)),
    );
  }

  async function onConfirmDelete() {
    if (!deleting) return;
    const ids = deleting.map((patient) => patient.id);
    setDeletePending(true);
    try {
      const outcome = cascade ? await deletePatientRecords(ids) : await deletePatientAccounts(ids);
      const refused = [...outcome.skipped, ...outcome.failed];
      const removed = outcome.deleted.length;
      toast({
        title:
          removed === 0
            ? "Nothing was deleted"
            : `${removed} patient ${removed === 1 ? "account" : "accounts"} deleted`,
        description:
          refused.map((row) => `${row.patientHisId}: ${row.reason ?? "skipped"}`).join(" · ") ||
          (cascade
            ? "Records, files and the portal login were permanently removed."
            : "Portal login removed — the patient record and results are still on file."),
        variant: removed === 0 || outcome.failed.length > 0 ? "destructive" : undefined,
      });
      setSelected(new Set());
      closeDelete();
      void refetch();
    } catch (error) {
      toast({
        title: "Delete failed",
        description: error instanceof Error ? error.message : "Nothing was removed.",
        variant: "destructive",
      });
    } finally {
      setDeletePending(false);
    }
  }

  const selectedPatients = patients.filter((patient) => selected.has(patient.id));
  const confirmMatches = confirmText.trim() === DELETE_CONFIRM_WORD;
  const canSubmitDelete = confirmMatches && (!cascade || cascadeAck);

  return (
    <AdminLayout title="Patient accounts" fill>
      <div className="flex h-full min-h-0 flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-[#64706A]">
            View portal accounts and access-code requests. Access codes are issued per document. To answer a
            Forgot Access Code request, click the document-code icon to issue a new code for the requested
            document and email it — the old code for that document stops working.
          </p>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, HIS ID, or email…"
            className="w-full border-[#DDE5E0] bg-white sm:w-72"
          />
        </div>

        {selectedPatients.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E3E8E4] bg-[#F6F4EF] px-4 py-2.5">
            <p className="text-sm font-semibold text-[#17221D]">
              {selectedPatients.length} selected
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="rounded-lg border border-[#DDE5E0] bg-white px-3 py-1.5 text-sm font-semibold text-[#64706A]"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => openDelete(selectedPatients)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#8E3344] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#7a2b3a]"
              >
                <Trash2 className="h-4 w-4" />
                Delete selected accounts
              </button>
            </div>
          </div>
        ) : null}

        <AdminCard className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <AdminTable
            headers={[
              patients.length > 0 ? (
                <Checkbox
                  key="select-all"
                  aria-label="Select all patients on this page"
                  checked={selected.size === patients.length}
                  onCheckedChange={toggleAll}
                />
              ) : null,
              "Patient",
              "HIS ID",
              "Email",
              "Results",
              "Access code request",
              "Portal",
              "",
            ]}
            loading={isLoading && patients.length === 0}
            empty={!isLoading && patients.length === 0 ? "No patient accounts found." : undefined}
          >
            {patients.map((patient) => (
              <tr key={patient.id} className="hover:bg-[#F6F4EF]/80">
                <td className="px-4 py-3">
                  <Checkbox
                    aria-label={`Select ${patient.firstName} ${patient.lastName}`}
                    checked={selected.has(patient.id)}
                    onCheckedChange={() => toggleOne(patient.id)}
                  />
                </td>
                <td className="px-4 py-3 font-semibold text-[#17221D]">
                  {patient.firstName} {patient.middleName ? `${patient.middleName} ` : ""}
                  {patient.lastName}
                </td>
                <td className="px-4 py-3 font-mono text-xs text-[#64706A]">{patient.patientHisId}</td>
                <td className="px-4 py-3 text-[#64706A]">{patient.email || "—"}</td>
                <td className="px-4 py-3 tabular-nums text-[#17221D]">{patient.resultCount}</td>
                <td className="px-4 py-3">
                  {patient.accessCodeRequestedAt ? (
                    <span className="inline-flex rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                      Requested
                    </span>
                  ) : (
                    <span className="text-xs text-[#64706A]">—</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <StatusPill active={patient.portalActive} />
                </td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      className="rounded-lg p-1.5 text-[#64706A] hover:bg-[#F6F4EF]"
                      aria-label="View account"
                      onClick={() => setViewing(patient)}
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className="rounded-lg p-1.5 text-[#64706A] hover:bg-[#F6F4EF]"
                      aria-label="Reset password"
                      onClick={() => setPasswordFor(patient)}
                    >
                      <KeyRound className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className="rounded-lg p-1.5 text-[#64706A] hover:bg-[#F6F4EF]"
                      aria-label="Manage document access codes"
                      title="Manage document access codes"
                      onClick={() => setCodesFor(patient)}
                    >
                      <FileKey2 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className="rounded-lg p-1.5 text-[#64706A] hover:bg-[#f8ecef] hover:text-[#8E3344]"
                      aria-label="Delete account"
                      title="Delete account"
                      onClick={() => openDelete([patient])}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </AdminTable>
        </AdminCard>
      </div>

      <Dialog
        open={Boolean(viewing)}
        onOpenChange={(open) => {
          if (!open) setViewing(null);
        }}
      >
        <DialogContent className="w-[min(96vw,32rem)] sm:rounded-2xl">
          <DialogHeader className="text-left">
            <DialogTitle className="text-[#153D2B]">Patient account</DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Portal login details, not the hospital chart.
            </DialogDescription>
          </DialogHeader>
          {viewing ? (
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <Cell label="Display name" value={`${viewing.firstName} ${viewing.lastName}`} />
              <Cell label="HIS ID" value={viewing.patientHisId} />
              <Cell label="Date of birth" value={formatDateOfBirth(viewing.dateOfBirth)} />
              <Cell label="Email" value={viewing.email || "—"} />
              <Cell label="Phone" value={viewing.mobileNumber || "—"} />
              <Cell label="Results on file" value={String(viewing.resultCount)} />
              <Cell label="Portal" value={viewing.portalActive ? "Active" : "Inactive"} />
              <Cell
                label="Access code request"
                value={viewing.accessCodeRequestedAt ? "Requested — regenerate the document's code" : "None"}
              />
            </dl>
          ) : null}
          {viewing ? (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-[#64706A]">
                Each document has its own access code. Use <strong>Manage document access codes</strong> to issue a
                new code for the document the patient needs and email it. The previous code for that document stops
                working.
              </p>
              <Button
                type="button"
                className="h-11 w-full gap-2 bg-[#2F7D4A] text-white hover:bg-[#25653C]"
                onClick={() => {
                  setCodesFor(viewing);
                  setViewing(null);
                }}
              >
                <FileKey2 className="h-4 w-4" />
                Manage document access codes
              </Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <DocumentAccessCodesDialog
        patient={codesFor}
        onOpenChange={(open) => {
          if (!open) setCodesFor(null);
        }}
      />

      <PasswordDialog
        open={Boolean(passwordFor)}
        onOpenChange={(open) => {
          if (!open) setPasswordFor(null);
        }}
        title={`Reset portal password · ${passwordFor ? `${passwordFor.firstName} ${passwordFor.lastName}` : ""}`}
        description="This updates the patient portal password. Use 8+ characters with upper, lower, number, and special character."
        pending={resetting}
        onSubmit={(password) => void onResetPassword(password)}
      />
      <Dialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open) closeDelete(); }}>
        <DialogContent className="w-[min(96vw,34rem)] sm:rounded-2xl">
          <DialogHeader className="text-left">
            <DialogTitle className="text-[#8E3344]">
              {deleting && deleting.length > 1
                ? `Delete ${deleting.length} patient accounts?`
                : "Delete this patient account?"}
            </DialogTitle>
            <DialogDescription className="text-[#64706A]">
              The portal login is removed along with its active sessions, notifications and messages. The patient
              can be given a new login later.
            </DialogDescription>
          </DialogHeader>

          <ul className="max-h-32 space-y-1 overflow-y-auto rounded-lg bg-[#F6F4EF] px-3 py-2 text-sm text-[#17221D]">
            {(deleting ?? []).map((patient) => (
              <li key={patient.id} className="flex items-center justify-between gap-3">
                <span className="font-semibold">
                  {patient.firstName} {patient.middleName ? `${patient.middleName} ` : ""}
                  {patient.lastName}
                </span>
                <span className="font-mono text-xs text-[#64706A]">{patient.patientHisId}</span>
              </li>
            ))}
          </ul>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#E3E8E4] px-3 py-2.5">
            <Checkbox
              className="mt-0.5"
              checked={cascade}
              onCheckedChange={(checked) => {
                const next = checked === true;
                setCascade(next);
                if (!next) setCascadeAck(false);
              }}
            />
            <span>
              <span className="block text-sm font-semibold text-[#17221D]">
                Also delete this patient&apos;s records in the database
              </span>
              <span className="mt-0.5 block text-xs text-[#64706A]">
                Removes results and their uploaded files, doctor notes, conversations, support requests, identity
                photos and the patient row itself.
              </span>
            </span>
          </label>

          <div>
            <label htmlFor="patient-delete-confirm" className="text-xs font-semibold uppercase tracking-wide text-[#64706A]">
              Type {DELETE_CONFIRM_WORD} to confirm
            </label>
            <Input
              id="patient-delete-confirm"
              value={confirmText}
              onChange={(event) => setConfirmText(event.target.value)}
              placeholder={DELETE_CONFIRM_WORD}
              autoComplete="off"
              className="mt-1 border-[#DDE5E0] bg-white"
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeDelete} disabled={deletePending}>
              Cancel
            </Button>
            <button
              type="button"
              disabled={!canSubmitDelete || deletePending}
              onClick={() => void onConfirmDelete()}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#8E3344] px-4 text-sm font-semibold text-white hover:bg-[#7a2b3a] disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" />
              {deletePending ? "Deleting…" : cascade ? "Delete records permanently" : "Delete accounts"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleting) && cascade && !cascadeAck}
        onOpenChange={(open) => {
          if (!open) setCascade(false);
        }}
      >
        <DialogContent className="w-[min(96vw,30rem)] sm:rounded-2xl">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2 text-[#8E3344]">
              <AlertTriangle className="h-5 w-5" aria-hidden />
              Heads up — permanent deletion
            </DialogTitle>
            <DialogDescription className="text-[#64706A]">
              Every record of the selected patient(s) will be deleted from the database, including uploaded result
              files and identity photos. Recovery is impossible: there is no undo, no archive, and no restore from
              the portal. Only the audit trail of this deletion remains.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCascade(false)}>
              Go back
            </Button>
            <button
              type="button"
              onClick={() => setCascadeAck(true)}
              className="inline-flex h-10 items-center justify-center rounded-md bg-[#8E3344] px-4 text-sm font-semibold text-white hover:bg-[#7a2b3a]"
            >
              I understand
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-[#64706A]">{label}</dt>
      <dd className="mt-0.5 break-all font-semibold text-[#17221D]">{value}</dd>
    </div>
  );
}
