import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, MapPin, Search } from "lucide-react";
import { StaffLayout } from "@/components/layout/staff-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IdDocumentQueue } from "@/components/staff/id-document-queue";
import { useToast } from "@/hooks/use-toast";
import {
  DECLINE_REASON_LABELS,
  fetchIdentityCaptureImageUrl,
  fetchIdentityCaptures,
  type IdentityCaptureReviewRow,
} from "@/lib/identity-review-api";

const STATUS_STYLES: Record<IdentityCaptureReviewRow["status"], string> = {
  captured: "bg-green-100 text-green-800",
  declined: "bg-amber-100 text-amber-900",
  missing: "bg-red-100 text-red-900",
  image_purged: "bg-slate-100 text-slate-700",
};

function statusLabel(row: IdentityCaptureReviewRow): string {
  if (row.status === "captured") return "Photo on file";
  if (row.status === "declined") return `Declined — ${DECLINE_REASON_LABELS[row.declineReason ?? ""] ?? row.declineReason}`;
  if (row.status === "image_purged") return "Photo deleted after retention";
  return "Missing — no photo and no decline recorded";
}

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString("en-PH") : "—";
}

function OriginCell({ ip, userAgent }: { ip: string | null; userAgent: string | null }) {
  if (!ip) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="min-w-0">
      <p className="font-mono text-xs">{ip}</p>
      <p className="max-w-[260px] truncate text-xs text-muted-foreground" title={userAgent ?? undefined}>
        {userAgent ?? "No user agent"}
      </p>
    </div>
  );
}

const LOCATION_STATUS_LABELS: Record<string, string> = {
  denied: "Not shared (permission denied)",
  unavailable: "Unavailable on the device",
  timeout: "Not found in time",
  unsupported: "Browser cannot share location",
};

/** What the patient's device reported; a map opens only when staff click it. */
function LocationCell({ location }: { location: IdentityCaptureReviewRow["location"] }) {
  if (!location) return <span className="text-muted-foreground">—</span>;
  if (location.status !== "captured" || location.latitude == null || location.longitude == null) {
    return <span className="text-xs text-muted-foreground">{LOCATION_STATUS_LABELS[location.status] ?? location.status}</span>;
  }
  const lat = location.latitude.toFixed(6);
  const lng = location.longitude.toFixed(6);
  return (
    <div className="min-w-0 text-xs">
      <p className="font-mono">
        {lat}, {lng}
      </p>
      <p className="text-muted-foreground">
        {location.accuracyM != null ? `±${location.accuracyM} m` : "accuracy not reported"}
        {location.recordedAt ? ` · ${when(location.recordedAt)}` : ""}
      </p>
      <a
        href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-semibold text-[#2F7D4A] underline underline-offset-2"
      >
        <MapPin className="h-3 w-3" /> Open map
      </a>
    </div>
  );
}

/** Shared by the Medical Records page (staff layout) and the Admin dashboard page. */
export function IdentityReviewContent() {
  return (
    <Tabs defaultValue="documents" className="flex h-full min-h-0 flex-col">
      <TabsList className="self-start">
        <TabsTrigger value="documents">ID documents</TabsTrigger>
        <TabsTrigger value="captures">Result-open photos</TabsTrigger>
      </TabsList>
      <TabsContent value="documents" className="min-h-0 flex-1">
        <IdDocumentQueue />
      </TabsContent>
      <TabsContent value="captures" className="min-h-0 flex-1">
        <CaptureRecords />
      </TabsContent>
    </Tabs>
  );
}

export default function IdentityReviewPage() {
  return (
    <StaffLayout title="Identity Review" fill>
      <IdentityReviewContent />
    </StaffLayout>
  );
}

function CaptureRecords() {
  const { toast } = useToast();
  const [draft, setDraft] = useState("");
  const [patientHisId, setPatientHisId] = useState("");
  const [photo, setPhoto] = useState<{ url: string; row: IdentityCaptureReviewRow } | null>(null);

  const capturesQuery = useQuery({
    queryKey: ["identity-captures", patientHisId],
    queryFn: () => fetchIdentityCaptures(patientHisId),
    enabled: patientHisId.length > 0,
    staleTime: 0,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setPatientHisId(draft.trim());
  }

  async function openPhoto(row: IdentityCaptureReviewRow) {
    try {
      const { url } = await fetchIdentityCaptureImageUrl(row.id);
      setPhoto({ url, row });
    } catch {
      toast({ title: "Photo unavailable", description: "The photo could not be opened.", variant: "destructive" });
    }
  }

  const rows = capturesQuery.data?.captures ?? [];

  return (
    <>
      <div className="flex h-full min-h-0 flex-col gap-4">
        <p className="st-muted text-sm">
          Who was holding the device when a patient opened a result. A screenshot or photo of an open result
          shows a Ref in its watermark; it matches the Ref column here. Every search and every photo view is
          recorded in the audit log.
        </p>

        <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Hospital Patient ID"
            aria-label="Hospital Patient ID"
            className="w-56"
          />
          <Button type="submit" disabled={!draft.trim()}>
            <Search className="mr-1.5 h-4 w-4" /> Show records
          </Button>
        </form>

        <div className="st-card min-h-0 flex-1 overflow-auto rounded-2xl">
          {!patientHisId ? (
            <div className="p-12 text-center text-muted-foreground">Enter a Hospital Patient ID to see its records.</div>
          ) : capturesQuery.isLoading ? (
            <div className="p-8 text-center text-muted-foreground">Loading records…</div>
          ) : capturesQuery.isError ? (
            <div className="p-12 text-center text-muted-foreground">Records could not be loaded.</div>
          ) : capturesQuery.data?.status === "unavailable" ? (
            <div className="p-12 text-center text-muted-foreground">
              Identity records are not installed yet (migration 031). Nothing is being recorded.
            </div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">No results have been opened by this patient yet.</div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 border-b border-[hsl(var(--st-border))] bg-[hsl(var(--st-cream))]">
                <tr>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Opened</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Ref</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Document</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Record</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Unlocked from</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Photo / decline from</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Location (device-reported)</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Photo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row) => (
                  <tr key={row.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{when(row.unlockedAt)}</td>
                    <td className="px-4 py-3 font-mono text-xs" title="Matches the Ref printed on the patient's screen">
                      {row.grantRef}
                    </td>
                    <td className="px-4 py-3">{row.resultLabel}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-1 text-xs font-medium ${STATUS_STYLES[row.status]}`}>
                        {statusLabel(row)}
                      </span>
                      {row.resolvedAt ? (
                        <p className="mt-1 text-xs text-muted-foreground">{when(row.resolvedAt)}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <OriginCell ip={row.unlockIpAddress} userAgent={row.unlockUserAgent} />
                    </td>
                    <td className="px-4 py-3">
                      <OriginCell ip={row.captureIpAddress} userAgent={row.captureUserAgent} />
                    </td>
                    <td className="px-4 py-3">
                      <LocationCell location={row.location} />
                    </td>
                    <td className="px-4 py-3">
                      {row.hasImage ? (
                        <Button type="button" size="sm" variant="outline" onClick={() => void openPhoto(row)}>
                          <Camera className="mr-1.5 h-4 w-4" /> View
                        </Button>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <Dialog open={photo != null} onOpenChange={(open) => !open && setPhoto(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{photo?.row.resultLabel}</DialogTitle>
            <DialogDescription>
              Taken {when(photo?.row.resolvedAt ?? null)} from {photo?.row.captureIpAddress ?? "—"}. SHA-256{" "}
              <span className="break-all font-mono text-xs">{photo?.row.sha256}</span>
            </DialogDescription>
          </DialogHeader>
          {photo ? (
            <img src={photo.url} alt="Photo taken when the result was opened" className="w-full rounded-lg bg-black object-contain" />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
