import { useEffect, useMemo, useState, type ElementType } from "react";
import { useQuery } from "@tanstack/react-query";
import { DoctorLayout } from "@/components/layout/doctor-layout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/doctor/shared";
import { useAuth } from "@/lib/auth";
import {
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  CreditCard,
  Download,
  FileDown,
  ReceiptText,
  Search,
  Wallet,
} from "lucide-react";
import {
  PAYMENT_STATUS_OPTIONS,
  defaultRange,
  downloadPaymentsCsv,
  exportPaymentsPdf,
  fetchDoctorPayments,
  formatPeso,
  formatRate,
  formatLongVoucherDate,
  searchTransactions,
  shiftDate,
  statusLabel,
  UNAVAILABLE_MESSAGE,
  type DoctorPaymentStatus,
  type DoctorPaymentTransaction,
  type DoctorPaymentsFilters,
} from "@/lib/doctor-payments";

const PAGE_SIZES = [10, 20, 50] as const;

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  icon: ElementType;
  tone: "green" | "blue" | "mint" | "red";
}) {
  const tones = {
    green: {
      wrap: "border-[hsl(var(--doc-green))]/20 bg-[hsl(var(--doc-green-soft))]/35",
      icon: "bg-[hsl(var(--doc-green-soft))] text-[hsl(var(--doc-green))]",
    },
    mint: {
      wrap: "border-[hsl(var(--doc-green))]/15 bg-white",
      icon: "bg-[hsl(var(--doc-green-soft))] text-[hsl(var(--doc-green))]",
    },
    blue: {
      wrap: "border-[hsl(var(--doc-blue))]/20 bg-[hsl(var(--doc-blue-soft))]",
      icon: "bg-[hsl(var(--doc-blue-soft))] text-[hsl(var(--doc-blue))]",
    },
    red: {
      wrap: "border-[hsl(var(--doc-maroon))]/20 bg-[hsl(var(--doc-maroon-soft))]",
      icon: "bg-[hsl(var(--doc-maroon-soft))] text-[hsl(var(--doc-maroon))]",
    },
  }[tone];

  return (
    <div className={`doc-card flex items-start gap-3 rounded-2xl border px-3 py-3 sm:px-4 ${tones.wrap}`}>
      <div className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full ${tones.icon}`}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-wide doc-muted">{label}</p>
        <p className="mt-1 truncate text-xl font-bold leading-tight tracking-tight text-[hsl(var(--doc-text))] sm:text-2xl">
          {value}
        </p>
        <p className="mt-0.5 text-[11px] doc-muted">{hint}</p>
      </div>
    </div>
  );
}

function PaymentStatusBadge({ status }: { status: DoctorPaymentStatus }) {
  const styles: Record<DoctorPaymentStatus, string> = {
    PAID: "bg-[hsl(var(--doc-green-soft))] text-[hsl(var(--doc-green))]",
    "PARTIALLY PAID": "bg-[hsl(var(--doc-blue-soft))] text-[hsl(var(--doc-blue))]",
    UNPAID: "bg-[hsl(var(--doc-maroon-soft))] text-[hsl(var(--doc-maroon))]",
  };
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${styles[status]}`}
    >
      {statusLabel(status)}
    </span>
  );
}

function AmountCell({ value, muted }: { value: number; muted?: boolean }) {
  return (
    <td
      className={`whitespace-nowrap px-3 py-3 text-right font-mono text-[13px] tabular-nums ${
        muted ? "doc-muted" : "text-[hsl(var(--doc-text))]"
      }`}
    >
      {formatPeso(value)}
    </td>
  );
}

function SummaryRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="text-xs doc-muted">{label}</span>
      <span
        className={`whitespace-nowrap font-mono text-[13px] tabular-nums ${
          strong ? "font-bold text-[hsl(var(--doc-heading))]" : "font-semibold text-[hsl(var(--doc-text))]"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function VoucherDialog({
  transaction,
  onOpenChange,
}: {
  transaction: DoctorPaymentTransaction | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={transaction !== null} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[90vh] w-[min(96vw,34rem)] overflow-y-auto sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="text-[hsl(var(--doc-heading))]">
            Voucher {transaction?.voucherNo ?? ""}
          </DialogTitle>
          <DialogDescription className="doc-muted">
            Read-only extract from the hospital payable voucher.
          </DialogDescription>
        </DialogHeader>
        {transaction ? (
          <div className="divide-y divide-[hsl(var(--doc-border))]">
            <SummaryRow label="Voucher date" value={formatLongVoucherDate(transaction.voucherDate)} />
            <SummaryRow label="Particulars" value={transaction.transactionType || "—"} />
            <SummaryRow label="Professional fees" value={formatPeso(transaction.grossAmount)} />
            <SummaryRow
              label="Discount"
              value={`${formatPeso(transaction.discountAmount)} (${formatRate(transaction.discountRate)})`}
            />
            <SummaryRow
              label="EWT"
              value={`${formatPeso(transaction.ewtAmount)} (${formatRate(transaction.ewtRate)})`}
            />
            <SummaryRow label="Net payable" value={formatPeso(transaction.netAmount)} strong />
            <SummaryRow label="Applied" value={formatPeso(transaction.appliedAmount)} />
            <SummaryRow label="Outstanding balance" value={formatPeso(transaction.outstandingBalance)} strong />
            <SummaryRow label="Input tax" value={formatPeso(transaction.inputTax)} />
            <SummaryRow label="Check voucher" value={formatPeso(transaction.checkVoucherAmount)} />
            <SummaryRow label="Cash receipt" value={formatPeso(transaction.cashReceiptAmount)} />
            <SummaryRow label="Debit memo" value={formatPeso(transaction.debitMemoAmount)} />
            <SummaryRow label="Terms" value={transaction.terms || "—"} />
            <SummaryRow label="Remarks" value={transaction.remarks || "—"} />
            <div className="flex items-center justify-between gap-3 py-2">
              <span className="text-xs doc-muted">Status</span>
              <PaymentStatusBadge status={transaction.paymentStatus} />
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export default function PhysicianPaymentsPage() {
  const { auth } = useAuth();
  const initial = useMemo(() => defaultRange(), []);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [status, setStatus] = useState<"ALL" | DoctorPaymentStatus>("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<DoctorPaymentTransaction | null>(null);
  const [exporting, setExporting] = useState<"none" | "pdf" | "excel">("none");
  const [exportError, setExportError] = useState<string | null>(null);

  const filters = useMemo<DoctorPaymentsFilters>(
    () => ({ from, to, status, page, limit: pageSize }),
    [from, to, status, page, pageSize],
  );

  const paymentsQuery = useQuery({
    queryKey: ["doctor-payments", from, to, status, page, pageSize],
    queryFn: () => fetchDoctorPayments(filters),
    staleTime: 60_000,
    retry: 1,
  });

  useEffect(() => {
    setPage(1);
  }, [from, to, status, pageSize]);

  const load = paymentsQuery.data;
  const isLoading = paymentsQuery.isLoading || !load;
  const ready = load?.status === "ready" ? load : null;
  const summary = ready?.summary ?? null;

  const rows = useMemo(
    () => (ready ? searchTransactions(ready.transactions, search) : []),
    [ready, search],
  );

  const total = ready?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const firstVisible = total === 0 ? 0 : (ready?.page ?? 1) * pageSize - pageSize + 1;
  const lastVisible = Math.min((ready?.page ?? 1) * pageSize, total);

  const amount = (value: number | undefined | null) =>
    isLoading ? "—" : value === undefined || value === null ? "—" : formatPeso(value);

  const showRangeError = Boolean(from && to && to < from);

  async function onExportPdf() {
    if (!ready) return;
    setExportError(null);
    setExporting("pdf");
    try {
      const statement = await fetchDoctorPayments({ ...filters, page: 1, limit: 100 });
      if (statement.status !== "ready") {
        setExportError(statement.message);
        return;
      }
      await exportPaymentsPdf({
        doctorName: `${auth.user?.firstName ?? ""} ${auth.user?.lastName ?? ""}`.trim(),
        filters,
        page: statement,
      });
    } catch {
      setExportError("Could not generate the PDF. Please try again.");
    } finally {
      setExporting("none");
    }
  }

  async function onExportExcel() {
    setExportError(null);
    setExporting("excel");
    try {
      await downloadPaymentsCsv(filters);
    } catch {
      setExportError("Could not download the spreadsheet. Please try again.");
    } finally {
      setExporting("none");
    }
  }

  const unavailable = load?.status === "unavailable" || load?.status === "error";
  const failureMessage =
    load && (load.status === "unmapped" || load.status === "unavailable" || load.status === "error")
      ? load.message
      : UNAVAILABLE_MESSAGE;

  return (
    <DoctorLayout title="Payments" fill>
      <div className="flex h-auto min-h-0 flex-col gap-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:h-full lg:overflow-hidden lg:pb-0">
        <p className="flex-shrink-0 text-xs doc-muted sm:text-sm">
          Professional fee vouchers from the hospital payable records, shown read-only.
        </p>

        {/* Toolbar */}
        <div className="doc-card flex flex-shrink-0 flex-col gap-2 rounded-2xl px-3 py-3 sm:px-4 lg:flex-row lg:flex-wrap lg:items-center">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold doc-muted">Date range</span>
            <input
              type="date"
              value={from}
              max={to}
              onChange={(event) => setFrom(event.target.value)}
              className="h-10 rounded-xl border border-[hsl(var(--doc-border))] bg-white px-3 text-sm"
              aria-label="From date"
            />
            <span className="text-xs doc-muted">to</span>
            <input
              type="date"
              value={to}
              min={from}
              onChange={(event) => setTo(event.target.value)}
              className="h-10 rounded-xl border border-[hsl(var(--doc-border))] bg-white px-3 text-sm"
              aria-label="To date"
            />
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-10 w-10 rounded-xl"
              aria-label="Previous day"
              onClick={() => {
                setFrom((value) => shiftDate(value, -1));
                setTo((value) => shiftDate(value, -1));
              }}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-10 w-10 rounded-xl"
              aria-label="Next day"
              onClick={() => {
                const nextTo = shiftDate(to, 1);
                if (nextTo > defaultRange().to) return;
                setTo(nextTo);
                setFrom((value) => shiftDate(value, 1));
              }}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as typeof status)}
            className="h-10 rounded-xl border border-[hsl(var(--doc-border))] bg-white px-3 text-sm"
            aria-label="Payment status filter"
          >
            {PAYMENT_STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="relative min-w-0 flex-1 lg:min-w-[12rem]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--doc-muted))]" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search voucher no., particulars, remarks…"
              className="h-10 w-full rounded-xl border border-[hsl(var(--doc-border))] bg-white pl-9 pr-3 text-sm outline-none focus:border-[hsl(var(--doc-green))]"
              aria-label="Search payment transactions"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              className="h-10 rounded-xl border-[hsl(var(--doc-border))] px-3"
              disabled={!ready || exporting !== "none"}
              onClick={() => void onExportPdf()}
            >
              <FileDown className="mr-1.5 h-4 w-4" />
              {exporting === "pdf" ? "Preparing…" : "Export PDF"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 rounded-xl border-[hsl(var(--doc-border))] px-3"
              disabled={!ready || exporting !== "none"}
              onClick={() => void onExportExcel()}
            >
              <Download className="mr-1.5 h-4 w-4" />
              {exporting === "excel" ? "Preparing…" : "Export Excel"}
            </Button>
          </div>
          {showRangeError ? (
            <p className="text-[11px] font-semibold text-[hsl(var(--doc-maroon))]">
              The end date must not be before the start date.
            </p>
          ) : null}
          {exportError ? (
            <p className="text-[11px] font-semibold text-[hsl(var(--doc-maroon))]">{exportError}</p>
          ) : null}
        </div>

        {/* KPI row */}
        <div className="grid flex-shrink-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4 xl:gap-3">
          <KpiCard
            tone="green"
            icon={CircleDollarSign}
            label="Total Fees"
            value={amount(summary?.totalProfessionalFees)}
            hint="Gross professional fees in range"
          />
          <KpiCard
            tone="red"
            icon={ReceiptText}
            label="Total Deductions"
            value={amount(summary?.totalDeductions)}
            hint={`Discounts ${amount(summary?.totalDiscounts)} · EWT ${amount(summary?.totalEwt)}`}
          />
          <KpiCard
            tone="blue"
            icon={Wallet}
            label="Net Payable"
            value={amount(summary?.totalNetPayable)}
            hint="Fees less deductions"
          />
          <KpiCard
            tone="mint"
            icon={CreditCard}
            label="Applied to Vouchers"
            value={amount(summary?.totalAppliedAmount)}
            hint={`Outstanding ${amount(summary?.outstandingBalance)}`}
          />
        </div>

        {/* Workspace */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,0.72fr)_minmax(0,0.28fr)] xl:overflow-hidden">
          <section className="doc-card flex min-h-[22rem] flex-col overflow-hidden rounded-2xl xl:min-h-0 xl:h-full">
            <div className="flex flex-shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--doc-border))] px-3 py-2.5 sm:px-4">
              <h2 className="text-sm font-semibold text-[hsl(var(--doc-text))]">Payment transactions</h2>
              <p className="text-xs font-semibold doc-muted">
                {isLoading ? "Loading…" : `${total} voucher${total === 1 ? "" : "s"}`}
              </p>
            </div>

            <div className="doc-scroll min-h-0 flex-1 overflow-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="sticky top-0 z-10 bg-[hsl(var(--doc-elevated))]">
                  <tr className="border-b border-[hsl(var(--doc-border))] text-left text-[11px] uppercase tracking-wide doc-muted">
                    <th className="px-4 py-2.5 font-semibold">Date</th>
                    <th className="px-3 py-2.5 font-semibold">Voucher No.</th>
                    <th className="px-3 py-2.5 font-semibold">Particulars</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Gross Fees</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Discount</th>
                    <th className="px-3 py-2.5 text-right font-semibold">EWT</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Net Payable</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Applied</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Balance</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 text-right font-semibold">View</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-16 text-center text-sm doc-muted">
                        Loading payment records…
                      </td>
                    </tr>
                  ) : rows.length > 0 ? (
                    rows.map((row) => (
                      <tr
                        key={row.transactionId}
                        className="border-b border-[hsl(var(--doc-border))] last:border-0 hover:bg-[hsl(var(--doc-elevated))]/60"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-semibold text-[hsl(var(--doc-text))]">
                          {formatLongVoucherDate(row.voucherDate)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-xs text-[hsl(var(--doc-text))]">
                          {row.voucherNo}
                        </td>
                        <td className="px-3 py-3">
                          <p className="text-[hsl(var(--doc-text))]">{row.transactionType || "—"}</p>
                          {row.remarks ? (
                            <p className="max-w-[16rem] truncate text-xs doc-muted">{row.remarks}</p>
                          ) : null}
                        </td>
                        <AmountCell value={row.grossAmount} />
                        <AmountCell value={row.discountAmount} muted />
                        <AmountCell value={row.ewtAmount} muted />
                        <AmountCell value={row.netAmount} />
                        <AmountCell value={row.appliedAmount} />
                        <AmountCell value={row.outstandingBalance} />
                        <td className="px-3 py-3">
                          <PaymentStatusBadge status={row.paymentStatus} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 rounded-lg"
                            onClick={() => setSelected(row)}
                          >
                            Details
                          </Button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={11} className="px-4 py-4">
                        {load?.status === "unmapped" ? (
                          <EmptyState
                            icon={CreditCard}
                            title="No payroll record is linked to this account."
                            description={load.message}
                            compact
                          />
                        ) : unavailable ? (
                          <EmptyState
                            icon={CreditCard}
                            title="Payment records are unavailable."
                            description={failureMessage}
                            compact
                            action={
                              <Button
                                type="button"
                                variant="outline"
                                className="rounded-xl"
                                onClick={() => void paymentsQuery.refetch()}
                              >
                                Retry
                              </Button>
                            }
                          />
                        ) : (
                          <EmptyState
                            icon={ReceiptText}
                            title="No vouchers in this range."
                            description={
                              search
                                ? "No transaction on this page matches the search text."
                                : "There are no professional fee vouchers for the selected dates and status."
                            }
                            compact
                          />
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[hsl(var(--doc-border))] px-3 py-2.5 sm:px-4">
              <p className="text-xs doc-muted">
                Showing {isLoading ? "…" : rows.length === 0 ? 0 : `${firstVisible} to ${lastVisible}`} of{" "}
                {isLoading ? "…" : total} transaction{total === 1 ? "" : "s"}
                {search ? " (page, after search)" : ""}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-8 w-8 rounded-lg"
                  disabled={page <= 1}
                  aria-label="Previous page"
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="inline-flex h-8 min-w-8 items-center justify-center rounded-lg bg-[hsl(var(--doc-green))] px-2 text-xs font-bold text-white">
                  {page}
                </span>
                <span className="text-xs doc-muted">of {totalPages}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-8 w-8 rounded-lg"
                  disabled={page >= totalPages}
                  aria-label="Next page"
                  onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <select
                  value={String(pageSize)}
                  onChange={(event) => setPageSize(Number(event.target.value))}
                  className="h-8 rounded-lg border border-[hsl(var(--doc-border))] bg-white px-2 text-xs"
                  aria-label="Rows per page"
                >
                  {PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} / page
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Summary column */}
          <aside className="doc-card flex min-h-0 flex-col overflow-hidden rounded-2xl xl:h-full">
            <div className="flex-shrink-0 border-b border-[hsl(var(--doc-border))] px-4 py-2.5">
              <h2 className="text-sm font-semibold text-[hsl(var(--doc-text))]">Payment Summary</h2>
            </div>
            <div className="doc-scroll min-h-0 flex-1 overflow-auto px-4 py-3">
              {isLoading ? (
                <p className="text-sm doc-muted">Computing totals from the hospital records…</p>
              ) : summary ? (
                <>
                  <SummaryRow label="Vouchers in range" value={String(summary.totalVouchers)} />
                  <SummaryRow label="Total professional fees" value={formatPeso(summary.totalProfessionalFees)} />
                  <SummaryRow label="Total discounts" value={formatPeso(summary.totalDiscounts)} />
                  <SummaryRow label="Total EWT" value={formatPeso(summary.totalEwt)} />
                  <SummaryRow label="Total deductions" value={formatPeso(summary.totalDeductions)} />
                  <SummaryRow label="Net payable" value={formatPeso(summary.totalNetPayable)} strong />
                  <SummaryRow label="Applied to vouchers" value={formatPeso(summary.totalAppliedAmount)} />
                  <SummaryRow label="Outstanding balance" value={formatPeso(summary.outstandingBalance)} strong />
                  <SummaryRow label="Check vouchers" value={formatPeso(summary.totalCheckVoucher)} />
                  <SummaryRow label="Cash receipts" value={formatPeso(summary.totalCashReceipt)} />
                  <SummaryRow label="Debit memos" value={formatPeso(summary.totalDebitMemo)} />
                  <p className="mt-3 text-[11px] leading-relaxed doc-muted">
                    “Applied” is net payable less the balance still on each voucher. It is inferred from the
                    payable record and is not proof that a disbursement was received; reconcile with Finance
                    before treating it as money collected.
                  </p>
                </>
              ) : (
                <p className="text-sm doc-muted">
                  {load?.status === "unmapped" || unavailable
                    ? "No figures are shown until the hospital records are reachable for this account."
                    : "No vouchers in this range."}
                </p>
              )}
            </div>
            <div className="flex min-h-0 flex-shrink-0 flex-col overflow-hidden border-t border-[hsl(var(--doc-border))] xl:max-h-[45%]">
              <div className="flex-shrink-0 px-4 py-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide doc-muted">By month</p>
              </div>
              <div className="doc-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-3">
                {ready && ready.monthly.length > 0 ? (
                  <ul className="space-y-1.5">
                    {ready.monthly.map((month) => (
                      <li key={`${month.paymentYear}-${month.paymentMonth}`} className="text-xs">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-semibold text-[hsl(var(--doc-text))]">
                            {month.monthName} {month.paymentYear}
                          </span>
                          <span className="font-mono tabular-nums text-[hsl(var(--doc-text))]">
                            {formatPeso(month.netPayable)}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 doc-muted">
                          <span>
                            {month.totalVouchers} voucher{month.totalVouchers === 1 ? "" : "s"} · applied{" "}
                            {formatPeso(month.appliedAmount)}
                          </span>
                          <span>due {formatPeso(month.outstandingBalance)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs doc-muted">No monthly totals for this range.</p>
                )}
              </div>
            </div>
          </aside>
        </div>
      </div>

      <VoucherDialog transaction={selected} onOpenChange={(open) => !open && setSelected(null)} />
    </DoctorLayout>
  );
}
