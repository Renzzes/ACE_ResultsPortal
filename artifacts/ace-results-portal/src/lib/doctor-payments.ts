/**
 * Doctor Portal Payments — presentation layer over the signed-in doctor's own
 * professional-fee vouchers.
 *
 * Every number here is already summed in SQL by the API (LiveDB_ACE is read with
 * SELECT only), so this module formats and filters; it never adds, subtracts or
 * estimates an amount. An "Applied" amount is NetAmount minus Balance — an
 * inference of what has been applied to the voucher, not a disbursement record.
 */

import { customFetch } from "@workspace/api-client-react";
import { jsPDF } from "jspdf";

export type DoctorPaymentStatus = "PAID" | "PARTIALLY PAID" | "UNPAID";

export type DoctorPaymentTransaction = {
  transactionId: number;
  voucherNo: string;
  voucherDate: string;
  grossAmount: number;
  discountRate: number | null;
  discountAmount: number;
  ewtRate: number | null;
  ewtAmount: number;
  netAmount: number;
  outstandingBalance: number;
  appliedAmount: number;
  transactionType: string;
  remarks: string;
  terms: string;
  inputTax: number;
  checkVoucherAmount: number;
  cashReceiptAmount: number;
  debitMemoAmount: number;
  paymentStatus: DoctorPaymentStatus;
};

export type DoctorPaymentSummary = {
  totalVouchers: number;
  totalProfessionalFees: number;
  totalDiscounts: number;
  totalEwt: number;
  totalDeductions: number;
  totalNetPayable: number;
  totalAppliedAmount: number;
  outstandingBalance: number;
  totalCheckVoucher: number;
  totalCashReceipt: number;
  totalDebitMemo: number;
};

export type DoctorPaymentMonth = {
  paymentYear: number;
  paymentMonth: number;
  monthName: string;
  totalVouchers: number;
  grossAmount: number;
  totalDiscount: number;
  totalEwt: number;
  netPayable: number;
  appliedAmount: number;
  outstandingBalance: number;
};

export type DoctorPaymentsFilters = {
  from: string;
  to: string;
  status: "ALL" | DoctorPaymentStatus;
  page: number;
  limit: number;
};

export type DoctorPaymentsPage = {
  status: "ready";
  from: string;
  to: string;
  page: number;
  limit: number;
  total: number;
  transactions: DoctorPaymentTransaction[];
  summary: DoctorPaymentSummary | null;
  monthly: DoctorPaymentMonth[];
};

export type DoctorPaymentsLoad =
  | DoctorPaymentsPage
  | { status: "unmapped"; message: string }
  | { status: "unavailable"; message: string }
  | { status: "error"; message: string };

export const UNMAPPED_MESSAGE =
  "This account is not linked to a hospital payroll record yet. Ask an administrator to set the HIS Datacenter ID on the account.";

export const UNAVAILABLE_MESSAGE =
  "Payment records are temporarily unavailable. LiveDB_ACE could not be reached.";

export const PAYMENT_STATUS_OPTIONS: Array<{ value: "ALL" | DoctorPaymentStatus; label: string }> = [
  { value: "ALL", label: "All Transactions" },
  { value: "PAID", label: "Paid" },
  { value: "PARTIALLY PAID", label: "Partially Paid" },
  { value: "UNPAID", label: "Unpaid" },
];

const EMPTY_SUMMARY: DoctorPaymentSummary = {
  totalVouchers: 0,
  totalProfessionalFees: 0,
  totalDiscounts: 0,
  totalEwt: 0,
  totalDeductions: 0,
  totalNetPayable: 0,
  totalAppliedAmount: 0,
  outstandingBalance: 0,
  totalCheckVoucher: 0,
  totalCashReceipt: 0,
  totalDebitMemo: 0,
};

/** Zero figures alongside an unmapped or unreachable response, so no card ever shows a half-truth. */
export function emptyPage(filters: DoctorPaymentsFilters): DoctorPaymentsPage {
  return {
    status: "ready",
    from: filters.from,
    to: filters.to,
    page: filters.page,
    limit: filters.limit,
    total: 0,
    transactions: [],
    summary: { ...EMPTY_SUMMARY },
    monthly: [],
  };
}

function query(filters: DoctorPaymentsFilters, extra?: Record<string, string>) {
  const q = new URLSearchParams({
    from: filters.from,
    to: filters.to,
    page: String(filters.page),
    limit: String(filters.limit),
  });
  if (filters.status !== "ALL") q.set("status", filters.status);
  for (const [key, value] of Object.entries(extra ?? {})) q.set(key, value);
  return q.toString();
}

export async function fetchDoctorPayments(
  filters: DoctorPaymentsFilters,
): Promise<DoctorPaymentsLoad> {
  try {
    const response = await customFetch<{
      status: "ok" | "unmapped" | "unavailable";
      error?: string;
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
      total?: number;
      transactions?: DoctorPaymentTransaction[];
      summary?: DoctorPaymentSummary | null;
      monthly?: DoctorPaymentMonth[];
    }>(`/api/physician/payments?${query(filters)}`);
    if (response.status === "unmapped") {
      return { status: "unmapped", message: response.error || UNMAPPED_MESSAGE };
    }
    if (response.status === "unavailable") {
      return { status: "unavailable", message: response.error || UNAVAILABLE_MESSAGE };
    }
    return {
      status: "ready",
      from: response.from ?? filters.from,
      to: response.to ?? filters.to,
      page: response.page ?? filters.page,
      limit: response.limit ?? filters.limit,
      total: response.total ?? 0,
      transactions: response.transactions ?? [],
      summary: response.summary ?? null,
      monthly: response.monthly ?? [],
    };
  } catch (error) {
    // A 503 from a missing account-link column carries the migration note; show it rather than a generic retry.
    const detail = (error as { data?: { error?: string } } | undefined)?.data;
    return {
      status: "error",
      message: detail?.error || "Unable to load payment records. Please try again.",
    };
  }
}

const pesoFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Screen amounts. The peso sign is safe in HTML but not in the PDF font, so exports use `pesoText`. */
export function formatPeso(value: number | null | undefined): string {
  return pesoFormatter.format(Number(value ?? 0));
}

export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${Number(value).toLocaleString("en-PH", { maximumFractionDigits: 2 })}%`;
}

export function pesoText(value: number | null | undefined): string {
  return `PHP ${Number(value ?? 0).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatLongVoucherDate(iso: string): string {
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString("en-PH", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function statusLabel(status: DoctorPaymentStatus): string {
  if (status === "PAID") return "Paid";
  if (status === "PARTIALLY PAID") return "Partially Paid";
  return "Unpaid";
}

/**
 * Search stays on the rows the server already returned for this page, so the
 * amounts shown are the same ones the summary was computed from.
 */
export function searchTransactions(
  rows: readonly DoctorPaymentTransaction[],
  term: string,
): DoctorPaymentTransaction[] {
  const q = term.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((row) =>
    [row.voucherNo, row.voucherDate, row.transactionType, row.terms, row.remarks, row.paymentStatus]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

export function defaultRange(today = new Date()): { from: string; to: string } {
  const iso = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(
      value.getDate(),
    ).padStart(2, "0")}`;
  return { from: `${today.getFullYear()}-01-01`, to: iso(today) };
}

export function shiftDate(iso: string, deltaDays: number): string {
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  parsed.setDate(parsed.getDate() + deltaDays);
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(
    parsed.getDate(),
  ).padStart(2, "0")}`;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * The complete list comes from the server's own CSV stream, so an export cannot
 * disagree with the on-screen totals.
 */
export async function downloadPaymentsCsv(filters: DoctorPaymentsFilters): Promise<void> {
  const blob = await customFetch<Blob>(
    `/api/physician/payments?${query(filters, { format: "csv" })}`,
    { responseType: "blob" },
  );
  saveBlob(blob, `professional-fees-${filters.from}-to-${filters.to}.csv`);
}

const BRAND = {
  forest: [15, 61, 46] as const,
  green: [31, 107, 69] as const,
  maroon: [139, 58, 70] as const,
  ink: [23, 37, 30] as const,
  muted: [102, 117, 108] as const,
  line: [227, 232, 228] as const,
  soft: [234, 245, 238] as const,
  white: [255, 255, 255] as const,
};

const INK: readonly [number, number, number] = [23, 37, 30];
const STATUS_RED: readonly [number, number, number] = [139, 58, 70];

/**
 * Widths are relative weights, scaled to the printable width at draw time.
 * A right-aligned column is filled from its right edge, so an amount can never
 * reach back into the column to its left.
 */
const PDF_COLUMNS = [
  { header: "Date", key: "date", width: 62 },
  { header: "Voucher No.", key: "voucher", width: 92 },
  { header: "Gross Fees", key: "gross", width: 80, align: "right" as const },
  { header: "Discount", key: "discount", width: 74, align: "right" as const },
  { header: "EWT", key: "ewt", width: 68, align: "right" as const },
  { header: "Net Payable", key: "net", width: 82, align: "right" as const },
  { header: "Applied", key: "applied", width: 78, align: "right" as const },
  { header: "Balance", key: "balance", width: 74, align: "right" as const },
  { header: "Status", key: "status", width: 70 },
];

/** The monthly grid shares the transactions grid's scaling rule: no fixed pixel offsets. */
const MONTHLY_COLUMNS = [
  { header: "Month", width: 110 },
  { header: "Vouchers", width: 62 },
  { header: "Gross", width: 84 },
  { header: "Discount", width: 78 },
  { header: "EWT", width: 78 },
  { header: "Net", width: 84 },
  { header: "Applied", width: 92 },
  { header: "Balance", width: 84 },
];

/** Left edge of every column, scaled so the grid exactly fills the printable width. */
function columnEdgesOf(columns: Array<{ width: number }>, left: number, right: number): number[] {
  const scale = (right - left) / columns.reduce((sum, column) => sum + column.width, 0);
  const edges: number[] = [left];
  for (const column of columns) edges.push(edges[edges.length - 1] + column.width * scale);
  return edges;
}

function cellValue(row: DoctorPaymentTransaction, key: string): string {  switch (key) {
    case "date":
      return row.voucherDate;
    case "voucher":
      return row.voucherNo;
    case "gross":
      return pesoText(row.grossAmount);
    case "discount":
      return pesoText(row.discountAmount);
    case "ewt":
      return pesoText(row.ewtAmount);
    case "net":
      return pesoText(row.netAmount);
    case "applied":
      return pesoText(row.appliedAmount);
    case "balance":
      return pesoText(row.outstandingBalance);
    default:
      return statusLabel(row.paymentStatus);
  }
}

export async function exportPaymentsPdf(input: {
  doctorName: string;
  filters: DoctorPaymentsFilters;
  page: DoctorPaymentsPage;
}): Promise<void> {
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  let y = 36;

  const columnEdges = columnEdgesOf(PDF_COLUMNS, margin + 6, pageWidth - margin - 6);

  function drawColumnText(index: number, text: string, baseline: number) {
    const column = PDF_COLUMNS[index];
    const rightAligned = column.align === "right";
    doc.text(text, rightAligned ? columnEdges[index + 1] - 4 : columnEdges[index] + 4, baseline, {
      align: rightAligned ? "right" : "left",
    });
  }

  doc.setFillColor(...BRAND.forest);
  doc.rect(0, 0, pageWidth, 70, "F");
  doc.setFillColor(...BRAND.maroon);
  doc.rect(0, 70, pageWidth, 3, "F");
  doc.setTextColor(...BRAND.white);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("ACE Medical Center Cebu", margin, 32);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text("Physician Professional Fees Statement", margin, 48);
  doc.text(`Period: ${input.page.from} to ${input.page.to}`, margin, 62);
  doc.text(
    input.doctorName || "Doctor",
    pageWidth - margin,
    32,
    { align: "right" },
  );
  doc.text(
    `Status filter: ${PAYMENT_STATUS_OPTIONS.find((o) => o.value === input.filters.status)?.label ?? "All Transactions"}`,
    pageWidth - margin,
    48,
    { align: "right" },
  );

  y = 96;
  const summary = input.page.summary;
  if (summary) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(...BRAND.forest);
    doc.text("Payment summary", margin, y);
    y += 16;
    const rows: Array<[string, string]> = [
      ["Vouchers in period", String(summary.totalVouchers)],
      ["Total professional fees", pesoText(summary.totalProfessionalFees)],
      ["Total discounts", pesoText(summary.totalDiscounts)],
      ["Total EWT", pesoText(summary.totalEwt)],
      ["Total deductions", pesoText(summary.totalDeductions)],
      ["Net payable", pesoText(summary.totalNetPayable)],
      ["Applied (net payable less balance)", pesoText(summary.totalAppliedAmount)],
      ["Outstanding balance", pesoText(summary.outstandingBalance)],
    ];
    const cardGap = 8;
    const cardW = (pageWidth - margin * 2 - cardGap * 3) / 4;
    rows.forEach((row, index) => {
      const col = index % 4;
      if (col === 0) {
        if (y + 46 > pageHeight - 60) {
          doc.addPage();
          y = 48;
        }
      }
      const x = margin + col * (cardW + cardGap);
      const top = y;
      doc.setFillColor(...BRAND.soft);
      doc.setDrawColor(...BRAND.line);
      doc.roundedRect(x, top, cardW, 40, 6, 6, "FD");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(...BRAND.muted);
      doc.text(row[0].toUpperCase(), x + 8, top + 15);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(...BRAND.forest);
      doc.text(row[1], x + 8, top + 31);
      if (col === 3 || index === rows.length - 1) y = top + 56;
    });
  }

  if (input.page.monthly.length > 0) {
    if (y + 60 > pageHeight - 60) {
      doc.addPage();
      y = 48;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(...BRAND.forest);
    doc.text("Monthly breakdown (by voucher date)", margin, y);
    y += 18;
    const monthlyEdges = columnEdgesOf(MONTHLY_COLUMNS, margin, pageWidth - margin);
    const monthlyValue = (month: DoctorPaymentMonth) => [
      `${month.monthName} ${month.paymentYear}`,
      String(month.totalVouchers),
      pesoText(month.grossAmount),
      pesoText(month.totalDiscount),
      pesoText(month.totalEwt),
      pesoText(month.netPayable),
      pesoText(month.appliedAmount),
      pesoText(month.outstandingBalance),
    ];
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...BRAND.muted);
    MONTHLY_COLUMNS.forEach((column, index) => doc.text(column.header, monthlyEdges[index], y));
    y += 6;
    doc.setDrawColor(...BRAND.line);
    doc.line(margin, y, pageWidth - margin, y);
    y += 12;
    for (const month of input.page.monthly) {
      if (y > pageHeight - 60) {
        doc.addPage();
        y = 48;
      }
      doc.setFontSize(8.5);
      doc.setTextColor(...BRAND.ink);
      monthlyValue(month).forEach((value, index) => doc.text(value, monthlyEdges[index], y));
      y += 14;
    }
    y += 10;
  }

  if (y + 60 > pageHeight - 60) {
    doc.addPage();
    y = 48;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...BRAND.forest);
  doc.text(`Transactions (${input.page.total} in period)`, margin, y);
  y += 18;

  const drawHeaderRow = () => {
    doc.setFillColor(...BRAND.forest);
    doc.roundedRect(margin, y - 10, pageWidth - margin * 2, 18, 4, 4, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...BRAND.white);
    PDF_COLUMNS.forEach((column, index) => drawColumnText(index, column.header, y + 2));
    y += 18;
  };
  drawHeaderRow();

  for (const row of input.page.transactions) {
    if (y > pageHeight - 60) {
      doc.addPage();
      y = 48;
      drawHeaderRow();
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    PDF_COLUMNS.forEach((column, index) => {
      const color =
        column.key === "status" && row.paymentStatus === "UNPAID" ? STATUS_RED : INK;
      doc.setTextColor(color[0], color[1], color[2]);
      drawColumnText(index, cellValue(row, column.key), y);
    });
    y += 14;
  }

  const pageCount = doc.getNumberOfPages();
  for (let index = 1; index <= pageCount; index += 1) {
    doc.setPage(index);
    doc.setDrawColor(...BRAND.line);
    doc.line(margin, pageHeight - 42, pageWidth - margin, pageHeight - 42);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...BRAND.muted);
    doc.text(
      "Applied = net payable less balance, inferred from the voucher. It is not a disbursement record. Read-only extract from LiveDB_ACE.",
      margin,
      pageHeight - 30,
    );
    doc.text(`Page ${index} of ${pageCount}`, pageWidth - margin, pageHeight - 30, {
      align: "right",
    });
  }

  saveBlob(doc.output("blob"), `professional-fees-${input.page.from}-to-${input.page.to}.pdf`);
}
