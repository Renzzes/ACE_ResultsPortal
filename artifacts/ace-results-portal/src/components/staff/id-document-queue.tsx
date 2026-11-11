import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  fetchIdentityDocumentImageUrl,
  fetchIdentityDocuments,
  reviewIdentityDocuments,
  type IdentityDocumentSubmission,
} from "@/lib/identity-review-api";

const STATUS_LABELS: Record<IdentityDocumentSubmission["status"], string> = {
  pending: "Waiting for review",
  approved: "Approved",
  rejected: "Rejected",
  superseded: "Replaced by a newer upload",
  expired: "Registration not completed",
};

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString("en-PH") : "—";
}

function SubmissionCard({ submission, onReviewed }: { submission: IdentityDocumentSubmission; onReviewed: () => void }) {
  const { toast } = useToast();
  const [images, setImages] = useState<Record<number, string> | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = submission.status === "pending";

  async function showImages() {
    try {
      const entries = await Promise.all(
        submission.sides
          .filter((side) => side.hasImage)
          .map(async (side) => [side.id, (await fetchIdentityDocumentImageUrl(side.id)).url] as const),
      );
      setImages(Object.fromEntries(entries));
    } catch {
      toast({ title: "ID images unavailable", description: "The images could not be opened.", variant: "destructive" });
    }
  }

  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    try {
      await reviewIdentityDocuments(submission.submissionId, decision, reason.trim());
      toast({ title: decision === "approve" ? "ID approved" : "ID rejected" });
      onReviewed();
    } catch (err) {
      const message = err instanceof Error ? err.message : "The decision could not be saved.";
      toast({ title: "Review not saved", description: message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="st-card rounded-2xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-mono text-sm font-semibold">{submission.patientHisId}</p>
          <p className="text-xs text-muted-foreground">
            Submitted {when(submission.submittedAt)} from <span className="font-mono">{submission.submittedIpAddress}</span>
          </p>
          <p className="max-w-[420px] truncate text-xs text-muted-foreground" title={submission.submittedUserAgent ?? undefined}>
            {submission.submittedUserAgent ?? "No user agent"}
          </p>
        </div>
        <div className="text-right text-xs">
          <p className="font-semibold">{STATUS_LABELS[submission.status]}</p>
          {submission.reviewedAt ? (
            <p className="text-muted-foreground">
              {submission.reviewedByName} · {when(submission.reviewedAt)}
            </p>
          ) : null}
          {submission.reviewReason ? <p className="text-muted-foreground">“{submission.reviewReason}”</p> : null}
          {submission.imagesDeletedAt ? (
            <p className="text-muted-foreground">Images deleted {when(submission.imagesDeletedAt)}</p>
          ) : null}
        </div>
      </div>

      {images ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {submission.sides.map((side) =>
            images[side.id] ? (
              <figure key={side.id}>
                <img
                  src={images[side.id]}
                  alt={`${side.side} of ID`}
                  className="aspect-8/5 w-full rounded-lg bg-black object-contain"
                  referrerPolicy="no-referrer"
                />
                <figcaption className="mt-1 break-all font-mono text-[10px] text-muted-foreground">
                  {side.side} · SHA-256 {side.sha256}
                </figcaption>
              </figure>
            ) : null,
          )}
        </div>
      ) : submission.sides.some((side) => side.hasImage) ? (
        <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => void showImages()}>
          <Eye className="mr-1.5 h-4 w-4" /> Show ID images
        </Button>
      ) : null}

      {pending ? (
        <div className="mt-3 space-y-2">
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            placeholder="Reason (required to reject; the patient sees it when signing in)"
            aria-label="Review reason"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy || !images} onClick={() => void decide("approve")}>
              <Check className="mr-1.5 h-4 w-4" /> Approve
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy || !images || reason.trim().length < 3}
              onClick={() => void decide("reject")}
            >
              <X className="mr-1.5 h-4 w-4" /> Reject
            </Button>
            {!images ? <span className="self-center text-xs text-muted-foreground">Open the images before deciding.</span> : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

/** Medical Records queue: approve or reject each registrant's ID; every view and decision is audited. */
export function IdDocumentQueue() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"pending" | "reviewed">("pending");
  const query = useQuery({
    queryKey: ["identity-documents", filter],
    queryFn: () => fetchIdentityDocuments(filter),
    staleTime: 0,
  });
  const submissions = query.data?.submissions ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <OptionSelect
        className="w-56 min-w-0 text-sm"
        value={filter}
        onChange={(value) => setFilter(value === "reviewed" ? "reviewed" : "pending")}
        ariaLabel="Which submissions"
        options={[
          { value: "pending", label: "Waiting for review" },
          { value: "reviewed", label: "Recently reviewed" },
        ]}
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto">
        {query.isLoading ? (
          <div className="p-8 text-center text-muted-foreground">Loading submissions…</div>
        ) : query.isError ? (
          <div className="p-12 text-center text-muted-foreground">Submissions could not be loaded.</div>
        ) : query.data?.status === "unavailable" ? (
          <div className="p-12 text-center text-muted-foreground">
            ID review is not installed yet (migration 032). Portal registration is paused until it is.
          </div>
        ) : submissions.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">
            {filter === "pending" ? "No IDs are waiting for review." : "No IDs have been reviewed yet."}
          </div>
        ) : (
          submissions.map((submission) => (
            <SubmissionCard
              key={submission.submissionId}
              submission={submission}
              onReviewed={() => void queryClient.invalidateQueries({ queryKey: ["identity-documents"] })}
            />
          ))
        )}
      </div>
    </div>
  );
}
