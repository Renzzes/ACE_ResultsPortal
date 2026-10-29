import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowLeft,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSearch,
  Filter,
  MoreVertical,
  Search,
} from "lucide-react";
import { StaffLayout } from "@/components/layout/staff-layout";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  downloadGetResultAppointmentsCsv,
  fetchStaffGetResultAppointments,
  type StaffGetResultAppointment,
  type StaffGetResultAppointmentStatus,
  type StaffGetResultAppointmentsQuery,
} from "@/lib/staff-dashboard-api";

const CATEGORY_LABELS: Record<string, string> = {
  laboratory: "Laboratory",
  radiology: "Radiology",
  ultrasound: "Ultrasound",
  ct_scan: "CT Scan",
  mri: "MRI",
  ecg: "ECG",
  echo_2d: "Echo",
  rehabilitation: "Rehabilitation",
  other: "Other",
};

const TYPE_OPTIONS = [
  { value: "", label: "All Types" },
  { value: "laboratory", label: "Laboratory Result" },
  { value: "radiology", label: "Radiology Result" },
  { value: "other", label: "Other" },
];

const STATUS_OPTIONS = [
  { value: "all", label: "All" },
  { value: "scheduled", label: "Scheduled" },
  { value: "for_release", label: "For Release" },
  { value: "released", label: "Released" },
];

const STATUS_LABELS: Record<StaffGetResultAppointmentStatus, string> = {
  scheduled: "Scheduled",
  for_release: "For Release",
  released: "Released",
};

const STATUS_CLASSES: Record<StaffGetResultAppointmentStatus, string> = {
  scheduled: "bg-[hsl(210_60%_94%)] text-[hsl(210_55%_40%)]",
  for_release: "bg-amber-100 text-amber-800",
  released: "bg-[hsl(var(--st-green-soft))] text-[hsl(var(--st-green))]",
};

const PAGE_SIZE_OPTIONS = [10, 20, 50];

function firstOfMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The booking is labelled by the result family once released, else by its department. */
function requestTypeLabel(row: StaffGetResultAppointment): string {
  const category = CATEGORY_LABELS[row.requestType];
  if (category) return `${category} Result`;
  const department = row.department?.trim();
  if (department) return `${department} Result`;
  return "Result";
}

function formatReleased(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function errorMessage(error: unknown): string {
  const data = (error as { data?: { message?: string; error?: string } } | null)?.data;
  return data?.message || data?.error || "Get Result appointments are temporarily unavailable.";
}

/** Page numbers to show: a window of five centred on the current page. */
function pageWindow(page: number, totalPages: number): number[] {
  const span = 5;
  const start = Math.max(1, Math.min(page - 2, totalPages - span + 1));
  const end = Math.min(totalPages, start + span - 1);
  const list: number[] = [];
  for (let n = start; n <= end; n += 1) list.push(n);
  return list;
}

export default function GetResultAppointmentsPage() {
  const [search, setSearch] = useState("");
  const [requestType, setRequestType] = useState("");
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(today());
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [exporting, setExporting] = useState(false);

  // The reference screen applies filters on demand, so the draft inputs above are
  // only copied into this query when Filter is pressed.
  const [applied, setApplied] = useState<StaffGetResultAppointmentsQuery>({
    from: firstOfMonth(),
    to: today(),
    status: "all",
    page: 1,
    pageSize: 10,
  });

  const query = useQuery({
    queryKey: ["staff-get-result-appointments", applied],
    queryFn: () => fetchStaffGetResultAppointments(applied),
    retry: 1,
    staleTime: 15_000,
  });

  const payload = query.data;
  const rows = useMemo(() => payload?.rows ?? [], [payload]);
  const total = payload?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, applied.page ?? 1), totalPages);
  const rangeStart = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const rangeEnd = Math.min(total, (safePage - 1) * pageSize + rows.length);

  const applyFilters = () => {
    setPage(1);
    setApplied({
      search: search.trim() || undefined,
      requestType: requestType || undefined,
      from: from || undefined,
      to: to || undefined,
      status,
      page: 1,
      pageSize,
    });
  };

  const changePage = (next: number) => {
    const bounded = Math.max(1, Math.min(next, totalPages));
    setPage(bounded);
    setApplied((current) => ({ ...current, page: bounded }));
  };

  const changePageSize = (next: number) => {
    setPageSize(next);
    setPage(1);
    setApplied((current) => ({ ...current, page: 1, pageSize: next }));
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadGetResultAppointmentsCsv({ ...applied, page: undefined, pageSize: undefined });
    } finally {
      setExporting(false);
    }
  };

  return (
    <StaffLayout
      title="Get Result Appointments"
      subtitle="View history of all Get Result requests and appointments."
      fill
      actions={
        <Button
          type="button"
          className="h-10 rounded-xl bg-[hsl(var(--st-green))] px-4 text-sm font-semibold text-white hover:opacity-95"
          disabled={exporting || query.isFetching}
          onClick={() => void exportCsv()}
        >
          <Download className="mr-1.5 h-4 w-4" />
          {exporting ? "Preparing..." : "Export"}
        </Button>
      }
    >
      <div className="flex h-full min-h-0 flex-col gap-4">
        <Link
          href="/dashboard"
          aria-label="Back to dashboard"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[hsl(var(--st-border))] bg-white text-[hsl(var(--st-text))] no-underline shadow-sm hover:border-[hsl(var(--st-green))]/40"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>

        <div className="flex flex-col gap-3 rounded-2xl border border-[hsl(var(--st-border))] bg-white p-3 shadow-sm lg:flex-row lg:flex-wrap lg:items-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs font-semibold text-[hsl(var(--st-text))]">Search</span>
            <span className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--st-muted))]" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") applyFilters();
                }}
                placeholder="Patient name, Patient ID, or Reference..."
                aria-label="Search Get Result appointments"
                className="h-10 w-full rounded-xl border border-[hsl(var(--st-border))] bg-[hsl(var(--st-cream))] pl-9 pr-3 text-sm text-[hsl(var(--st-text))] outline-none placeholder:text-[hsl(var(--st-muted))] focus-visible:border-[hsl(var(--st-green))] focus-visible:ring-2 focus-visible:ring-[hsl(var(--st-green))]/20"
              />
            </span>
          </label>

          <label className="flex flex-col gap-1 lg:w-[11rem]">
            <span className="text-xs font-semibold text-[hsl(var(--st-text))]">Type of Request</span>
            <select
              value={requestType}
              onChange={(event) => setRequestType(event.target.value)}
              aria-label="Filter by type of request"
              className="h-10 w-full rounded-xl border border-[hsl(var(--st-border))] bg-white px-3 text-sm text-[hsl(var(--st-text))]"
            >
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1 lg:w-[19rem]">
            <span className="text-xs font-semibold text-[hsl(var(--st-text))]">Date Range</span>
            <div className="flex h-10 items-center gap-1 rounded-xl border border-[hsl(var(--st-border))] bg-white px-2">
              <CalendarDays className="h-4 w-4 flex-shrink-0 text-[hsl(var(--st-muted))]" />
              <input
                type="date"
                value={from}
                max={to}
                onChange={(event) => setFrom(event.target.value)}
                aria-label="Date from"
                className="h-full min-w-0 flex-1 border-0 bg-transparent text-sm text-[hsl(var(--st-text))] outline-none"
              />
              <span className="text-sm st-muted">–</span>
              <input
                type="date"
                value={to}
                min={from}
                onChange={(event) => setTo(event.target.value)}
                aria-label="Date to"
                className="h-full min-w-0 flex-1 border-0 bg-transparent text-sm text-[hsl(var(--st-text))] outline-none"
              />
            </div>
          </div>

          <label className="flex flex-col gap-1 lg:w-[9rem]">
            <span className="text-xs font-semibold text-[hsl(var(--st-text))]">Status</span>
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
              aria-label="Filter by status"
              className="h-10 w-full rounded-xl border border-[hsl(var(--st-border))] bg-white px-3 text-sm text-[hsl(var(--st-text))]"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <Button
            type="button"
            className="h-10 rounded-xl bg-[hsl(var(--st-maroon))] px-5 text-sm font-semibold text-white hover:opacity-95"
            onClick={applyFilters}
          >
            <Filter className="mr-1.5 h-4 w-4" />
            Filter
          </Button>
        </div>

        <div className="st-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl">
          <div className="st-scroll min-h-0 flex-1 overflow-auto">
            {query.isLoading ? (
              <div className="flex flex-col gap-2 p-4" aria-busy="true" aria-label="Loading appointments">
                {[0, 1, 2, 3, 4].map((row) => (
                  <div key={row} className="h-10 animate-pulse rounded-xl bg-[hsl(var(--st-cream))]" />
                ))}
              </div>
            ) : query.isError ? (
              <div className="flex h-full min-h-[16rem] flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[hsl(var(--st-cream))]">
                  <FileSearch className="h-8 w-8 text-[hsl(var(--st-muted))]" />
                </div>
                <p className="text-lg text-[hsl(var(--st-text))]">Appointments unavailable</p>
                <p className="max-w-[34rem] text-sm st-muted">{errorMessage(query.error)}</p>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 rounded-xl border-[hsl(var(--st-border))] bg-white text-sm"
                  onClick={() => void query.refetch()}
                >
                  Retry
                </Button>
              </div>
            ) : rows.length === 0 ? (
              <div className="flex h-full min-h-[16rem] flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[hsl(var(--st-green-soft))]">
                  <CalendarDays className="h-8 w-8 text-[hsl(var(--st-green))]" />
                </div>
                <p className="text-lg text-[hsl(var(--st-text))]">No Get Result appointments</p>
                <p className="max-w-[30rem] text-sm st-muted">
                  Nothing was booked in this range with these filters. Widen the date range or clear
                  the search.
                </p>
              </div>
            ) : (
              <table className="w-full min-w-[68rem] text-sm">
                <thead className="sticky top-0 z-[1] border-b border-[hsl(var(--st-border))] bg-[hsl(var(--st-cream))]">
                  <tr>
                    <th className="w-12 px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      #
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Patient Name
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Patient ID
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Type of Get Result Request
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Date Released
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Appointment Reference
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Status
                    </th>
                    <th className="w-12 px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[hsl(var(--st-muted))]">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[hsl(var(--st-border))]">
                  {rows.map((row, index) => (
                    <tr key={row.key} className="hover:bg-[hsl(var(--st-cream))]/70">
                      <td className="px-3 py-3 text-[hsl(var(--st-muted))]">
                        {(safePage - 1) * pageSize + index + 1}
                      </td>
                      <td className="px-3 py-3 font-medium text-[hsl(var(--st-text))]">
                        {row.patientName}
                      </td>
                      <td className="px-3 py-3 text-[hsl(var(--st-text))]">
                        {row.patientId ?? "—"}
                      </td>
                      <td className="px-3 py-3 text-[hsl(var(--st-text))]">
                        {requestTypeLabel(row)}
                      </td>
                      <td className="px-3 py-3 text-[hsl(var(--st-text))]">
                        {row.dateReleased ? (
                          formatReleased(row.dateReleased)
                        ) : (
                          <span className="st-muted">Not released</span>
                        )}
                      </td>
                      <td className="px-3 py-3 font-semibold text-[hsl(var(--st-green))]">
                        {row.appointmentReference}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS_CLASSES[row.status]}`}
                        >
                          {STATUS_LABELS[row.status]}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 rounded-lg"
                              aria-label={`Actions for ${row.appointmentReference}`}
                            >
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="staff-shell">
                            <DropdownMenuItem asChild disabled={row.resultId == null}>
                              <Link
                                href={row.resultId == null ? "#" : `/results/${row.resultId}`}
                                className="no-underline"
                              >
                                View released result
                              </Link>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {!query.isLoading && !query.isError ? (
            <div className="flex flex-col gap-3 border-t border-[hsl(var(--st-border))] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm st-muted">
                Showing {rangeStart} to {rangeEnd} of {total.toLocaleString("en-US")} records
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 rounded-full"
                    disabled={safePage <= 1}
                    onClick={() => changePage(safePage - 1)}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  {pageWindow(safePage, totalPages).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => changePage(n)}
                      aria-current={n === safePage ? "page" : undefined}
                      className={`h-8 min-w-8 rounded-full px-2 text-sm font-semibold ${
                        n === safePage
                          ? "bg-[hsl(var(--st-green))] text-white"
                          : "border border-[hsl(var(--st-border))] bg-white text-[hsl(var(--st-text))]"
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 rounded-full"
                    disabled={safePage >= totalPages}
                    onClick={() => changePage(safePage + 1)}
                    aria-label="Next page"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
                <label className="flex items-center gap-2 text-sm st-muted">
                  per page
                  <select
                    className="h-9 rounded-xl border border-[hsl(var(--st-border))] bg-white px-2 text-sm text-[hsl(var(--st-text))]"
                    value={pageSize}
                    onChange={(event) => changePageSize(Number(event.target.value))}
                    aria-label="Rows per page"
                  >
                    {PAGE_SIZE_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n} per page
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </StaffLayout>
  );
}
