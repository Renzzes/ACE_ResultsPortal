import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  customFetch,
  getListResultsQueryKey,
  getResultDownloadUrl,
  useListResults,
  type ListResultsParams,
} from "@workspace/api-client-react";
import { AdminLayout } from "@/components/layout/admin-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useDebouncedValue } from "@/lib/staff-permissions";

const STATUS = ["", "pending", "released", "archived"] as const;
const PAGE_SIZE = 30;

const EXPIRY_OPTIONS = [
  { value: "", label: "Choose code expiry…" },
  { value: "30", label: "30 days" },
  { value: "15", label: "15 days" },
  { value: "7", label: "7 days" },
  { value: "3", label: "3 days" },
  { value: "1", label: "1 day" },
  { value: "custom", label: "Custom (days)…" },
  { value: "none", label: "Never expires (remove)" },
] as const;

const MAX_CUSTOM_DAYS = 365;

type ExpiryItem = {
  resultId: number;
  durationDays: number | null;
  hasCode: boolean;
  expiresAt: string | null;
  expired: boolean;
};

type ExpiryLookup = { ready: boolean; message?: string; items: ExpiryItem[] };

function formatDateTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
}

function dayLabel(days: number) {
  return `${days} day${days === 1 ? "" : "s"}`;
}

function expiryLabel(item: ExpiryItem | undefined) {
  if (!item || item.durationDays == null) return { text: "Never expires", tone: "text-[#66756C]" };
  if (!item.hasCode) return { text: `${dayLabel(item.durationDays)} · no code yet`, tone: "text-[#66756C]" };
  if (item.expired && item.expiresAt) {
    return { text: `Expired ${formatDateTime(item.expiresAt)}`, tone: "text-[#8B3A46] font-semibold" };
  }
  if (item.expiresAt) {
    return { text: `${dayLabel(item.durationDays)} · until ${formatDateTime(item.expiresAt)}`, tone: "text-[#1F6B45]" };
  }
  return { text: dayLabel(item.durationDays), tone: "text-[#66756C]" };
}

function errorText(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const DEFAULT_EXPIRY_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "15", label: "15 days" },
  { value: "7", label: "7 days" },
  { value: "3", label: "3 days" },
  { value: "1", label: "1 day" },
  { value: "custom", label: "Custom (days)…" },
  { value: "none", label: "Never expires" },
] as const;

type DefaultExpiryLookup = { ready: boolean; message?: string; durationDays: number | null };

function DefaultCodeExpiryControl() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState("");
  const [customDays, setCustomDays] = useState("");

  const query = useQuery<DefaultExpiryLookup>({
    queryKey: ["/api/admin/results/access-code-expiry/default"],
    queryFn: () => customFetch<DefaultExpiryLookup>("/api/admin/results/access-code-expiry/default"),
    refetchOnWindowFocus: false,
  });
  const ready = query.data?.ready === true;

  useEffect(() => {
    if (!query.data?.ready) return;
    const days = query.data.durationDays;
    if (days == null) {
      setChoice("none");
      setCustomDays("");
    } else if (DEFAULT_EXPIRY_OPTIONS.some((option) => option.value === String(days))) {
      setChoice(String(days));
      setCustomDays("");
    } else {
      setChoice("custom");
      setCustomDays(String(days));
    }
  }, [query.data]);

  const chosenDays = (): number | null | undefined => {
    if (choice === "none") return null;
    const raw = choice === "custom" ? customDays.trim() : choice;
    if (!/^\d+$/.test(raw)) return undefined;
    const days = Number(raw);
    return days >= 1 && days <= MAX_CUSTOM_DAYS ? days : undefined;
  };

  const save = useMutation({
    mutationFn: () =>
      customFetch<DefaultExpiryLookup>("/api/admin/results/access-code-expiry/default", {
        method: "PUT",
        body: JSON.stringify({ durationDays: chosenDays() ?? null }),
      }),
    onSuccess: (outcome) => {
      toast({
        title: "Default code expiry saved",
        description:
          outcome.durationDays == null
            ? "Codes for newly uploaded results will never expire."
            : `Codes for newly uploaded results will expire after ${dayLabel(outcome.durationDays)}.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/results/access-code-expiry/default"] });
    },
    onError: (err) => toast({ title: errorText(err, "Could not save the default expiry"), variant: "destructive" }),
  });

  const canSave = ready && choice !== "" && chosenDays() !== undefined && !save.isPending;

  return (
    <div className="ad-card flex flex-wrap items-center gap-2 rounded-xl px-3 py-2.5">
      <p className="text-sm font-semibold text-[#17251E]">Default code expiry for new results</p>
      <select
        value={choice}
        onChange={(event) => setChoice(event.target.value)}
        className="h-9 rounded-md border border-[#E3E8E4] bg-white px-2 text-sm"
        aria-label="Default code expiry for new results"
        disabled={!ready}
      >
        <option value="" disabled>
          {query.isLoading ? "Loading…" : "Choose default…"}
        </option>
        {DEFAULT_EXPIRY_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {choice === "custom" ? (
        <div className="flex items-center gap-1.5">
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_CUSTOM_DAYS}
            step={1}
            value={customDays}
            onChange={(event) => setCustomDays(event.target.value)}
            placeholder="e.g. 45"
            className="h-9 w-24 border-[#E3E8E4]"
            aria-label="Default custom number of days"
          />
          <span className="text-xs text-[#66756C]">days (1–{MAX_CUSTOM_DAYS})</span>
        </div>
      ) : null}
      <Button
        type="button"
        size="sm"
        className="h-9 bg-[#1F6B45] text-white hover:bg-[#1F6B45]/90"
        disabled={!canSave}
        onClick={() => save.mutate()}
      >
        {save.isPending ? "Saving…" : "Save default"}
      </Button>
      <p className="basis-full text-[11px] text-[#66756C]">
        {ready
          ? "Every newly uploaded result automatically gets this code lifetime, counted from when the code is emailed. Existing results keep their current expiry; change them with the tools below."
          : query.data?.message ?? "Access code expiry is not set up yet."}
      </p>
    </div>
  );
}

export default function AdminResultsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [page, setPage] = useState(1);
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [expiryChoice, setExpiryChoice] = useState("");
  const [customDays, setCustomDays] = useState("");
  const [applyTarget, setApplyTarget] = useState<"selected" | "all">("selected");
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [status, debouncedSearch]);

  const params: ListResultsParams = {
    page,
    limit: PAGE_SIZE,
    status: (status || undefined) as ListResultsParams["status"],
    search: debouncedSearch || undefined,
  };
  const { data, isLoading, isError, refetch } = useListResults(params, {
    query: { queryKey: getListResultsQueryKey(params) },
  });
  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);

  const expiryQuery = useQuery({
    queryKey: ["/api/admin/results/access-code-expiry", rowIds.join(",")],
    queryFn: () =>
      customFetch<ExpiryLookup>(`/api/admin/results/access-code-expiry?resultIds=${encodeURIComponent(rowIds.join(","))}`),
    enabled: rowIds.length > 0,
    refetchOnWindowFocus: false,
  });
  const expiryById = useMemo(
    () => new Map((expiryQuery.data?.items ?? []).map((item) => [item.resultId, item])),
    [expiryQuery.data],
  );
  const expiryReady = expiryQuery.data?.ready !== false;

  const allOnPageSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someOnPageSelected = rows.some((row) => selected.has(row.id));

  const toggleRow = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const togglePage = () =>
    setSelected((current) => {
      const next = new Set(current);
      if (allOnPageSelected) rowIds.forEach((id) => next.delete(id));
      else rowIds.forEach((id) => next.add(id));
      return next;
    });

  /** Days for the chosen option; null means "never expires"; undefined means not valid yet. */
  const chosenDays = (): number | null | undefined => {
    if (expiryChoice === "none") return null;
    const raw = expiryChoice === "custom" ? customDays.trim() : expiryChoice;
    if (!/^\d+$/.test(raw)) return undefined;
    const days = Number(raw);
    return days >= 1 && days <= MAX_CUSTOM_DAYS ? days : undefined;
  };

  const applyExpiry = useMutation({
    mutationFn: () => {
      const durationDays = chosenDays() ?? null;
      const body =
        applyTarget === "all"
          ? { allResults: true, durationDays }
          : { resultIds: [...selected], durationDays };
      return customFetch<{ updated: number; cleared: boolean }>("/api/admin/results/access-code-expiry", {
        method: "PUT",
        body: JSON.stringify(body),
      });
    },
    onSuccess: (outcome) => {
      toast({
        title: outcome.cleared ? "Access codes set to never expire" : "Access code expiry saved",
        description:
          applyTarget === "all"
            ? "Applied to all results."
            : `Applied to ${selected.size} selected result${selected.size === 1 ? "" : "s"}.`,
      });
      setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/results/access-code-expiry"] });
    },
    onError: (err) => toast({ title: errorText(err, "Could not save the expiry"), variant: "destructive" }),
  });

  const days = chosenDays();
  const ruleReady = expiryChoice !== "" && days !== undefined;
  const targetReady = applyTarget === "all" || selected.size > 0;
  const confirmSummary =
    days == null
      ? "Document access codes will never expire"
      : `Each document access code will be valid for ${dayLabel(days)} after it is issued; current codes get a fresh ${dayLabel(days)} starting now`;

  async function openUploadedFile(id: number) {
    setOpeningId(id);
    try {
      const file = await getResultDownloadUrl(id);
      if (!file?.url) {
        toast({ title: "File unavailable", description: "This result does not have a file to open.", variant: "destructive" });
        return;
      }
      const separator = file.url.includes("?") ? "&" : "?";
      const opened = window.open(`${file.url}${separator}inline=1`, "_blank", "noopener,noreferrer");
      if (!opened) {
        toast({ title: "Pop-up blocked", description: "Allow pop-ups to open the diagnostic file.", variant: "destructive" });
      }
    } catch {
      toast({ title: "Could not open file", description: "You don't have permission to view this file.", variant: "destructive" });
    } finally {
      setOpeningId(null);
    }
  }

  return (
    <AdminLayout title="Results Management" subtitle="Pending, released, and archived diagnostic files." fill>
      <div className="flex h-full min-h-0 flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            className="h-10 rounded-md border border-[#E3E8E4] bg-white px-3 text-sm"
            aria-label="Filter by status"
          >
            {STATUS.map((item) => (
              <option key={item || "all"} value={item}>
                {item ? item[0].toUpperCase() + item.slice(1) : "All statuses"}
              </option>
            ))}
          </select>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search patient name or HIS ID"
            className="w-full max-w-xs border-[#E3E8E4]"
          />
        </div>

        <DefaultCodeExpiryControl />

        <div className="ad-card flex flex-wrap items-center gap-2 rounded-xl px-3 py-2.5">
          <p className="text-sm font-semibold text-[#17251E]">Access code expiry</p>
          <select
            value={expiryChoice}
            onChange={(event) => setExpiryChoice(event.target.value)}
            className="h-9 rounded-md border border-[#E3E8E4] bg-white px-2 text-sm"
            aria-label="Access code expiry"
            disabled={!expiryReady}
          >
            {EXPIRY_OPTIONS.map((option) => (
              <option key={option.value || "choose"} value={option.value} disabled={option.value === ""}>
                {option.label}
              </option>
            ))}
          </select>
          {expiryChoice === "custom" ? (
            <div className="flex items-center gap-1.5">
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_CUSTOM_DAYS}
                step={1}
                value={customDays}
                onChange={(event) => setCustomDays(event.target.value)}
                placeholder="e.g. 45"
                className="h-9 w-24 border-[#E3E8E4]"
                aria-label="Custom number of days"
              />
              <span className="text-xs text-[#66756C]">days (1–{MAX_CUSTOM_DAYS})</span>
            </div>
          ) : null}
          <select
            value={applyTarget}
            onChange={(event) => setApplyTarget(event.target.value as "selected" | "all")}
            className="h-9 rounded-md border border-[#E3E8E4] bg-white px-2 text-sm"
            aria-label="Apply to"
            disabled={!expiryReady}
          >
            <option value="selected">Selected results ({selected.size})</option>
            <option value="all">ALL results</option>
          </select>
          <Button
            type="button"
            size="sm"
            className="h-9 bg-[#1F6B45] text-white hover:bg-[#1F6B45]/90"
            disabled={!expiryReady || !ruleReady || !targetReady || applyExpiry.isPending}
            onClick={() => setConfirmOpen(true)}
          >
            {applyExpiry.isPending ? "Saving…" : "Apply"}
          </Button>
          {selected.size > 0 ? (
            <Button type="button" size="sm" variant="ghost" className="h-9 text-xs" onClick={() => setSelected(new Set())}>
              Clear selection
            </Button>
          ) : null}
          <p className="basis-full text-[11px] text-[#66756C]">
            {expiryReady
              ? "The countdown starts when the code is issued (existing codes start now). After it expires the patient sees the result but must request a new code. Regenerating a code starts a new countdown. Staff and doctors keep access."
              : expiryQuery.data?.message ?? "Access code expiry is not set up yet."}
          </p>
        </div>

        <section className="ad-card ace-scroll min-h-0 flex-1 overflow-auto rounded-xl">
          {isLoading ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="h-10 animate-pulse rounded-lg bg-[#EAF5EE]" />
              ))}
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center gap-2 p-10 text-center text-sm text-[#66756C]">
              <p>Could not load results.</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <p className="p-10 text-center text-sm text-[#66756C]">No results match these filters.</p>
          ) : (
            <table className="w-full min-w-[860px] text-sm">
              <thead className="sticky top-0 z-10 bg-[#EAF5EE]">
                <tr>
                  <th className="w-10 px-4 py-3 text-left">
                    <input
                      type="checkbox"
                      aria-label="Select all results on this page"
                      className="h-4 w-4 accent-[#1F6B45]"
                      checked={allOnPageSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = !allOnPageSelected && someOnPageSelected;
                      }}
                      onChange={togglePage}
                    />
                  </th>
                  {["Result", "Patient", "Department", "Status", "Code expires", "Uploaded by", ""].map((header) => (
                    <th key={header} className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[#66756C]">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8E4]">
                {rows.map((row) => {
                  const expiry = expiryLabel(expiryById.get(row.id));
                  return (
                    <tr key={row.id} className={selected.has(row.id) ? "bg-[#F4FAF6]" : undefined}>
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.originalFileName}`}
                          className="h-4 w-4 accent-[#1F6B45]"
                          checked={selected.has(row.id)}
                          onChange={() => toggleRow(row.id)}
                        />
                      </td>
                      <td className="px-4 py-3 font-medium text-[#17251E]">{row.originalFileName}</td>
                      <td className="px-4 py-3 text-[#66756C]">{row.patientName || "—"}</td>
                      <td className="px-4 py-3 capitalize text-[#66756C]">{String(row.category).replaceAll("_", " ")}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${row.status === "pending" ? "bg-[#F8ECEF] text-[#8B3A46]" : row.status === "released" ? "bg-[#EAF5EE] text-[#1F6B45]" : "bg-[#F7F8F5] text-[#66756C]"}`}>
                          {row.status}
                        </span>
                      </td>
                      <td className={`px-4 py-3 text-xs ${expiry.tone}`}>{expiryQuery.isLoading ? "…" : expiry.text}</td>
                      <td className="px-4 py-3 text-[#66756C]">{row.uploadedByName || "Staff"}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          className="text-[12px] font-semibold text-[#1F6B45] disabled:opacity-60"
                          disabled={openingId === row.id}
                          onClick={() => void openUploadedFile(row.id)}
                        >
                          {openingId === row.id ? "Opening…" : "Open"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#66756C]">
          <p>
            {total} result{total === 1 ? "" : "s"}
            {selected.size > 0 ? ` · ${selected.size} selected` : ""}
          </p>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <span>
              Page {page} of {pageCount}
            </span>
            <Button type="button" size="sm" variant="outline" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </div>
        </div>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apply access code expiry?</AlertDialogTitle>
            <AlertDialogDescription>
              Applies to{" "}
              {applyTarget === "all"
                ? "ALL results in the system"
                : `${selected.size} selected result${selected.size === 1 ? "" : "s"}`}
              . {confirmSummary}. Staff and doctors keep access.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => applyExpiry.mutate()}>Apply</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminLayout>
  );
}
