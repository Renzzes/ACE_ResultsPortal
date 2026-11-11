import { useId, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import type { PortalAssignedDoctor } from "@workspace/api-client-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChevronDown, ChevronUp, ExternalLink, Users } from "lucide-react";
import { usePortalMessagesEnabled } from "@/lib/comms-api";

const SUMMARY_AVATAR_LIMIT = 3;
const PANEL_LIST_LIMIT = 3;

function doctorInitials(name: string): string {
  return name
    .replace(/^Dr\.\s*/i, "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";
}

function sortByAssignedAt(doctors: PortalAssignedDoctor[]): PortalAssignedDoctor[] {
  return [...doctors].sort(
    (a, b) => new Date(a.assignedAt).getTime() - new Date(b.assignedAt).getTime(),
  );
}

function DoctorAvatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const dim = size === "sm" ? "h-7 w-7 text-[10px]" : "h-10 w-10 text-xs";
  return (
    <span
      className={`inline-flex flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] font-bold text-[#075C3B] ring-2 ring-white ${dim}`}
      aria-hidden
    >
      {doctorInitials(name)}
    </span>
  );
}

export function AssignedDoctorsSummary({
  doctors,
  loading,
  error,
  onRetry,
}: {
  doctors: PortalAssignedDoctor[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const messages = usePortalMessagesEnabled(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const sorted = useMemo(() => sortByAssignedAt(doctors), [doctors]);
  const count = sorted.length;
  const primary = sorted[0] ?? null;
  const summaryAvatars = sorted.slice(0, SUMMARY_AVATAR_LIMIT);
  const summaryOverflow = Math.max(0, count - SUMMARY_AVATAR_LIMIT);
  const panelDoctors = sorted.slice(0, PANEL_LIST_LIMIT);
  const panelOverflow = Math.max(0, count - PANEL_LIST_LIMIT);

  if (loading) {
    return (
      <div className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
          <Users className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="h-3 w-24 animate-pulse rounded bg-[#E4F5EC]" />
          <div className="h-4 w-36 animate-pulse rounded bg-[#E4F5EC]" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
          <Users className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-[#687A93]">Assigned Doctors</p>
          <p className="mt-0.5 text-[13px] font-semibold text-[#101D3A]">Unable to load</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="mt-1 text-[12px] font-semibold text-[#07864B] underline underline-offset-2"
            >
              Retry
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (count === 0) {
    return (
      <div className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
          <Users className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-[#687A93]">Assigned Doctors</p>
          <p className="mt-0.5 text-[13px] font-semibold text-[#101D3A]">Not yet assigned</p>
          <p className="mt-0.5 text-[11px] leading-snug text-[#687A93]">
            Your care team will appear here when physicians are assigned.
          </p>
        </div>
      </div>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className="group flex w-full min-w-0 items-start gap-2.5 rounded-xl text-left outline-none transition hover:bg-[#F6F9F7] focus-visible:ring-2 focus-visible:ring-[#07864B]/40 focus-visible:ring-offset-2"
          aria-expanded={open}
          aria-controls={titleId}
          aria-label={
            open
              ? `Collapse assigned doctors list, ${count} doctors`
              : `Expand assigned doctors list, ${count} doctors`
          }
        >
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
            <Users className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-[11px] font-medium text-[#687A93]">Assigned Doctors</p>
              <span className="inline-flex rounded-full bg-[#E4F5EC] px-2 py-0.5 text-[10px] font-semibold text-[#07864B]">
                {count} {count === 1 ? "Doctor" : "Doctors"}
              </span>
            </div>
            <div className="mt-1 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-[#101D3A]">
                  {primary?.name ?? "Assigned"}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-[#687A93]">
                  {count === 1
                    ? "Your assigned physician"
                    : `${count} physicians assigned to your care`}
                </p>
              </div>
              <div className="flex flex-shrink-0 items-center gap-1 pt-0.5">
                <div className="flex -space-x-2" aria-hidden>
                  {summaryAvatars.map((doctor) => (
                    <DoctorAvatar key={doctor.id} name={doctor.name} size="sm" />
                  ))}
                  {summaryOverflow > 0 ? (
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#D8EEE3] text-[10px] font-bold text-[#075C3B] ring-2 ring-white">
                      +{summaryOverflow}
                    </span>
                  ) : null}
                </div>
                {open ? (
                  <ChevronUp className="h-4 w-4 text-[#687A93]" aria-hidden />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#687A93]" aria-hidden />
                )}
              </div>
            </div>
          </div>
        </button>
      </PopoverTrigger>
      <PopoverContent
        id={titleId}
        align="start"
        side="bottom"
        sideOffset={10}
        className="w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-[#DFE9E4] bg-white p-0 shadow-[0_12px_32px_rgb(21_61_43_/_0.14)]"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="border-b border-[#DFE9E4] px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
              <Users className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-[15px] font-bold text-[#101D3A]">
                Assigned Doctors ({count})
              </h3>
              <p className="mt-0.5 text-[12px] leading-snug text-[#687A93]">
                These are the physicians assigned to your care at ACE Medical Center Cebu.
              </p>
            </div>
          </div>
        </div>

        <ul className="divide-y divide-[#DFE9E4]">
          {panelDoctors.map((doctor) => (
            <li key={doctor.id} className="flex items-center gap-3 px-4 py-3">
              <DoctorAvatar name={doctor.name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[#101D3A]">{doctor.name}</p>
                <p className="mt-0.5 text-[12px] text-[#687A93]">Assigned physician</p>
              </div>
            </li>
          ))}
        </ul>

        {!messages.enabled ? null : panelOverflow > 0 ? (
          <div className="flex items-center justify-between gap-3 bg-[#EAF7F0] px-4 py-3">
            <div className="flex min-w-0 items-start gap-2">
              <Users className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#07864B]" aria-hidden />
              <p className="text-[12px] leading-snug text-[#075C3B]">
                {panelOverflow} more doctor{panelOverflow === 1 ? "" : "s"} assigned. Message your care
                team to reach any assigned physician.
              </p>
            </div>
            <Link
              href="/portal/messages"
              className="inline-flex flex-shrink-0 items-center gap-1 text-[12px] font-semibold text-[#07864B] no-underline hover:underline"
              onClick={() => setOpen(false)}
            >
              View All Doctors
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 bg-[#EAF7F0] px-4 py-3">
            <p className="text-[12px] leading-snug text-[#075C3B]">
              Need to reach your care team? Open Messages to contact an assigned doctor.
            </p>
            <Link
              href="/portal/messages"
              className="inline-flex flex-shrink-0 items-center gap-1 text-[12px] font-semibold text-[#07864B] no-underline hover:underline"
              onClick={() => setOpen(false)}
            >
              Messages
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
