/**
 * Physician professional fees — read-only against LiveDB_ACE.
 *
 * Source object: dbo.vwVouchersPayableMstrList (hospital-owned). The Portal never
 * writes to it, never joins it to its own tables, and only ever asks for the
 * vouchers of the FK_psDatacenter belonging to the signed-in doctor account.
 *
 * Every figure the Payments page shows comes from the columns of that view; nothing
 * is recomputed in JavaScript, so the cards, the monthly rows and the transaction
 * table can never disagree with each other or with the hospital ledger.
 */
import { HospitalQueryError } from "../errors";
import { hisRequest, hisSql as sql } from "../his-pool";
import { isHospitalUnavailableError, loadHospitalDatabaseName } from "../hospital-config";

const FORBIDDEN_SQL = /\b(DROP|TRUNCATE|DELETE|ALTER|UPDATE|INSERT|MERGE|CREATE|EXEC|EXECUTE|sp_executesql)\b/i;

const VOUCHER_VIEW = "dbo.vwVouchersPayableMstrList";

/** The only voucher family the Payments page reports. */
const DOCTORS_DESCRIPTION = "DOCTORS";

/** Upper bound for one request; the export path uses it to pull a whole window. */
export const MAX_PAGE_SIZE = 5000;

export type DoctorPaymentStatus = "PAID" | "PARTIALLY PAID" | "UNPAID";

export type DoctorPaymentVoucherRow = {
  transactionId: number;
  voucherNo: string;
  voucherDate: string;
  doctorName: string;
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

export type DoctorPaymentSummaryRow = {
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

export type DoctorPaymentMonthRow = {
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

export type DoctorPaymentsQuery = {
  datacenterId: number;
  fromDate: string;
  toDate: string;
  status?: DoctorPaymentStatus | null;
};

export type DoctorPaymentsPage<T> =
  | { ok: true; rows: T[]; total: number }
  | { ok: false; reason: "unconfigured" | "unavailable"; detail?: string };

export type DoctorPaymentsValue<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "unconfigured" | "unavailable"; detail?: string };

function assertReadOnlySelect(sqlText: string): void {
  if (!/^\s*SELECT\b/is.test(sqlText)) {
    throw new HospitalQueryError();
  }
  if (FORBIDDEN_SQL.test(sqlText)) {
    throw new HospitalQueryError();
  }
}

/** Carries the SQL Server message so the route can log why LiveDB_ACE was unreachable. */
function unavailable(err: unknown): { ok: false; reason: "unavailable"; detail: string } {
  const detail = err instanceof Error ? err.message : String(err);
  return { ok: false, reason: "unavailable", detail };
}

/**
 * node-mssql surfaces DECIMAL/MONEY as either a number or an exact numeric string
 * depending on the driver setting, so both are accepted and never rounded here.
 */
function toAmount(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function toNullableAmount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return toAmount(value);
}

function toText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const y = value.getUTCFullYear();
    const m = `${value.getUTCMonth() + 1}`.padStart(2, "0");
    const d = `${value.getUTCDate()}`.padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const text = toText(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

function paymentStatusOf(row: Record<string, unknown>): DoctorPaymentStatus {
  const raw = toText(row.paymentStatus).toUpperCase();
  if (raw === "PAID" || raw === "PARTIALLY PAID" || raw === "UNPAID") {
    return raw as DoctorPaymentStatus;
  }
  return "UNPAID";
}

const APPLIED_AMOUNT_SQL = `
    CASE
        WHEN netamount IS NULL OR balance IS NULL THEN 0
        WHEN netamount - balance < 0 THEN 0
        ELSE netamount - balance
    END`;

const PAYMENT_STATUS_SQL = `
    CASE
        WHEN ISNULL(balance, 0) <= 0 THEN 'PAID'
        WHEN balance < netamount THEN 'PARTIALLY PAID'
        ELSE 'UNPAID'
    END`;

/**
 * Status filters written so that each one selects exactly the rows the
 * PAYMENT_STATUS_SQL CASE labels that way — no overlap, no gap.
 */
const STATUS_PREDICATES: Record<DoctorPaymentStatus, string> = {
  PAID: "ISNULL(balance, 0) <= 0",
  "PARTIALLY PAID": "ISNULL(balance, 0) > 0 AND balance < netamount",
  UNPAID: "ISNULL(balance, 0) > 0 AND (netamount IS NULL OR balance >= netamount)",
};

/**
 * The hospital ledger only ever shows posted, non-cancelled, non-deleted
 * vouchers. Every LiveDB_ACE reader must apply this, or the doctor directory
 * would count vouchers the Payments page refuses to show.
 */
export const LEDGER_FLAG_PREDICATE = `    AND ISNULL(postflag, 0) = 1
    AND ISNULL(cancelflag, 0) = 0
    AND ISNULL(deleteflag, 0) = 0`;

function baseWhere(): string {
  return `
WHERE
    FK_psDatacenter = @DoctorDatacenterID
    AND UPPER(LTRIM(RTRIM(description))) = @Description
    AND docdate >= @StartDate
    AND docdate < DATEADD(DAY, 1, @EndDate)
${LEDGER_FLAG_PREDICATE}`;
}

function statusWhere(status: DoctorPaymentStatus | null | undefined): string {
  if (!status) return "";
  return `    AND ${STATUS_PREDICATES[status]}`;
}

function bindQuery(req: sql.Request, input: DoctorPaymentsQuery): sql.Request {
  return req
    .input("DoctorDatacenterID", sql.Int, input.datacenterId)
    .input("Description", sql.NVarChar(64), DOCTORS_DESCRIPTION)
    .input("StartDate", sql.Date, input.fromDate)
    .input("EndDate", sql.Date, input.toDate);
}

function validQuery(input: DoctorPaymentsQuery): boolean {
  return (
    Number.isInteger(input.datacenterId) &&
    input.datacenterId > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(input.toDate) &&
    input.fromDate <= input.toDate
  );
}

function mapVoucherRow(row: Record<string, unknown>): DoctorPaymentVoucherRow {
  return {
    transactionId: Number(row.transactionId),
    voucherNo: toText(row.voucherNo),
    voucherDate: toIsoDate(row.voucherDate),
    doctorName: toText(row.doctorName),
    grossAmount: toAmount(row.grossAmount),
    discountRate: toNullableAmount(row.discountRate),
    discountAmount: toAmount(row.discountAmount),
    ewtRate: toNullableAmount(row.ewtRate),
    ewtAmount: toAmount(row.ewtAmount),
    netAmount: toAmount(row.netAmount),
    outstandingBalance: toAmount(row.outstandingBalance),
    appliedAmount: toAmount(row.appliedAmount),
    transactionType: toText(row.transactionType),
    remarks: toText(row.remarks),
    terms: toText(row.terms),
    inputTax: toAmount(row.inputTax),
    checkVoucherAmount: toAmount(row.checkVoucherAmount),
    cashReceiptAmount: toAmount(row.cashReceiptAmount),
    debitMemoAmount: toAmount(row.debitMemoAmount),
    paymentStatus: paymentStatusOf(row),
  };
}

const VOUCHER_COLUMNS = `
    PK_TRXNO AS transactionId,
    docnum AS voucherNo,
    docdate AS voucherDate,
    fullname AS doctorName,
    amount AS grossAmount,
    discrate AS discountRate,
    discamount AS discountAmount,
    ewtrate AS ewtRate,
    ewtamount AS EWTAmount,
    netamount AS netAmount,
    balance AS outstandingBalance,${APPLIED_AMOUNT_SQL} AS appliedAmount,
    description AS transactionType,
    remarks AS remarks,
    terms AS terms,
    vatamount AS inputTax,
    cvamount AS checkVoucherAmount,
    cramount AS cashReceiptAmount,
    dmamount AS debitMemoAmount,${PAYMENT_STATUS_SQL} AS paymentStatus`;

/** Voucher sequence column, confirmed against the live view before it is used. */
let voucherOrderColumn: Promise<string> | null = null;

async function orderColumn(): Promise<string> {
  if (!voucherOrderColumn) {
    voucherOrderColumn = (async () => {
      try {
        const req = await hisRequest();
        const probeSql = `
SELECT COLUMN_NAME AS columnName
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = N'dbo' AND TABLE_NAME = @view
`;
        assertReadOnlySelect(probeSql);
        const result = await req
          .input("view", sql.NVarChar(128), "vwVouchersPayableMstrList")
          .query(probeSql);
        const names = new Set(
          (result.recordset as { columnName?: string }[]).map((row) =>
            toText(row.columnName).toLowerCase(),
          ),
        );
        if (names.has("docno")) return "docno";
        if (names.has("docnum")) return "docnum";
        return "PK_TRXNO";
      } catch {
        return "docnum";
      }
    })();
  }
  return voucherOrderColumn;
}

/**
 * Posted doctor payment vouchers in a date window, newest first.
 * Paging is applied to the same filtered set the summary uses.
 */
export async function listDoctorPaymentVouchers(
  input: DoctorPaymentsQuery & { page: number; limit: number },
): Promise<DoctorPaymentsPage<DoctorPaymentVoucherRow>> {
  if (!validQuery(input)) return { ok: false, reason: "unconfigured" };
  try {
    loadHospitalDatabaseName();
  } catch (err) {
    if (isHospitalUnavailableError(err)) return { ok: false, reason: "unavailable" };
    throw err;
  }

  const where = `${baseWhere()}\n${statusWhere(input.status)}`;
  const order = await orderColumn();
  const limit = Math.trunc(input.limit);
  const page = Math.trunc(input.page);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    return { ok: false, reason: "unconfigured" };
  }
  if (!Number.isInteger(page) || page < 1) return { ok: false, reason: "unconfigured" };
  const offset = (page - 1) * limit;

  const selectSql = `
SELECT${VOUCHER_COLUMNS}
FROM ${VOUCHER_VIEW}${where}
ORDER BY docdate DESC, ${order} DESC
OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY
`;
  const countSql = `
SELECT COUNT(*) AS total
FROM ${VOUCHER_VIEW}${where}
`;

  assertReadOnlySelect(selectSql);
  assertReadOnlySelect(countSql);

  try {
    const countReq = bindQuery(await hisRequest(), input);
    const countResult = await countReq.query(countSql);
    const total = toAmount((countResult.recordset[0] as { total?: number } | undefined)?.total);

    const req = bindQuery(await hisRequest(), input);
    const result = await req.query(selectSql);
    return {
      ok: true,
      rows: (result.recordset as Record<string, unknown>[]).map(mapVoucherRow),
      total,
    };
  } catch (err) {
    return unavailable(err);
  }
}

/** The four dashboard cards plus the payment summary panel, over the whole window. */
export async function summarizeDoctorPayments(
  input: DoctorPaymentsQuery,
): Promise<DoctorPaymentsValue<DoctorPaymentSummaryRow>> {
  if (!validQuery(input)) return { ok: false, reason: "unconfigured" };

  const where = `${baseWhere()}\n${statusWhere(input.status)}`;
  const selectSql = `
SELECT
    COUNT(*) AS totalVouchers,
    COALESCE(SUM(amount), 0) AS totalProfessionalFees,
    COALESCE(SUM(discamount), 0) AS totalDiscounts,
    COALESCE(SUM(ewtamount), 0) AS totalEwt,
    COALESCE(SUM(discamount), 0) + COALESCE(SUM(ewtamount), 0) AS totalDeductions,
    COALESCE(SUM(netamount), 0) AS totalNetPayable,
    COALESCE(SUM(${APPLIED_AMOUNT_SQL}), 0) AS totalAppliedAmount,
    COALESCE(SUM(balance), 0) AS outstandingBalance,
    COALESCE(SUM(cvamount), 0) AS totalCheckVoucher,
    COALESCE(SUM(cramount), 0) AS totalCashReceipt,
    COALESCE(SUM(dmamount), 0) AS totalDebitMemo
FROM ${VOUCHER_VIEW}${where}
`;

  assertReadOnlySelect(selectSql);

  try {
    const req = bindQuery(await hisRequest(), input);
    const result = await req.query(selectSql);
    const row = result.recordset[0] as Record<string, unknown> | undefined;
    if (!row) {
      return {
        ok: true,
        value: {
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
        },
      };
    }
    return {
      ok: true,
      value: {
        totalVouchers: toAmount(row.totalVouchers),
        totalProfessionalFees: toAmount(row.totalProfessionalFees),
        totalDiscounts: toAmount(row.totalDiscounts),
        totalEwt: toAmount(row.totalEwt),
        totalDeductions: toAmount(row.totalDeductions),
        totalNetPayable: toAmount(row.totalNetPayable),
        totalAppliedAmount: toAmount(row.totalAppliedAmount),
        outstandingBalance: toAmount(row.outstandingBalance),
        totalCheckVoucher: toAmount(row.totalCheckVoucher),
        totalCashReceipt: toAmount(row.totalCashReceipt),
        totalDebitMemo: toAmount(row.totalDebitMemo),
      },
    };
  } catch (err) {
    return unavailable(err);
  }
}

/**
 * Per-month totals for the payments chart. Grouped by voucher date, which is what
 * the ledger window filters on; actual disbursement dates are not in this view.
 */
export async function monthlyDoctorPayments(
  input: DoctorPaymentsQuery,
): Promise<DoctorPaymentsValue<DoctorPaymentMonthRow[]>> {
  if (!validQuery(input)) return { ok: false, reason: "unconfigured" };

  const where = `${baseWhere()}\n${statusWhere(input.status)}`;
  const selectSql = `
SELECT
    YEAR(docdate) AS paymentYear,
    MONTH(docdate) AS paymentMonth,
    DATENAME(MONTH, docdate) AS monthName,
    COUNT(*) AS totalVouchers,
    COALESCE(SUM(amount), 0) AS grossAmount,
    COALESCE(SUM(discamount), 0) AS totalDiscount,
    COALESCE(SUM(ewtamount), 0) AS totalEwt,
    COALESCE(SUM(netamount), 0) AS netPayable,
    COALESCE(SUM(${APPLIED_AMOUNT_SQL}), 0) AS appliedAmount,
    COALESCE(SUM(balance), 0) AS outstandingBalance
FROM ${VOUCHER_VIEW}${where}
GROUP BY
    YEAR(docdate),
    MONTH(docdate),
    DATENAME(MONTH, docdate)
ORDER BY paymentYear, paymentMonth
`;

  assertReadOnlySelect(selectSql);

  try {
    const req = bindQuery(await hisRequest(), input);
    const result = await req.query(selectSql);
    return {
      ok: true,
      value: (result.recordset as Record<string, unknown>[]).map((row) => ({
        paymentYear: toAmount(row.paymentYear),
        paymentMonth: toAmount(row.paymentMonth),
        monthName: toText(row.monthName),
        totalVouchers: toAmount(row.totalVouchers),
        grossAmount: toAmount(row.grossAmount),
        totalDiscount: toAmount(row.totalDiscount),
        totalEwt: toAmount(row.totalEwt),
        netPayable: toAmount(row.netPayable),
        appliedAmount: toAmount(row.appliedAmount),
        outstandingBalance: toAmount(row.outstandingBalance),
      })),
    };
  } catch (err) {
    return unavailable(err);
  }
}

/**
 * One voucher, still scoped to the caller's own FK_psDatacenter so that a guessed
 * transaction id can never read another physician's fees.
 */
export async function findDoctorPaymentVoucher(input: {
  datacenterId: number;
  transactionId: number;
}): Promise<DoctorPaymentsValue<DoctorPaymentVoucherRow | null>> {
  if (
    !Number.isInteger(input.datacenterId) ||
    input.datacenterId <= 0 ||
    !Number.isInteger(input.transactionId) ||
    input.transactionId <= 0
  ) {
    return { ok: false, reason: "unconfigured" };
  }

  const selectSql = `
SELECT TOP (1)${VOUCHER_COLUMNS}
FROM ${VOUCHER_VIEW}
WHERE
    FK_psDatacenter = @DoctorDatacenterID
    AND PK_TRXNO = @TransactionID
    AND UPPER(LTRIM(RTRIM(description))) = @Description
    AND ISNULL(postflag, 0) = 1
    AND ISNULL(cancelflag, 0) = 0
    AND ISNULL(deleteflag, 0) = 0
`;

  assertReadOnlySelect(selectSql);

  try {
    const req = await hisRequest();
    req
      .input("DoctorDatacenterID", sql.Int, input.datacenterId)
      .input("TransactionID", sql.BigInt, input.transactionId)
      .input("Description", sql.NVarChar(64), DOCTORS_DESCRIPTION);
    const result = await req.query(selectSql);
    const row = result.recordset[0] as Record<string, unknown> | undefined;
    return { ok: true, value: row ? mapVoucherRow(row) : null };
  } catch (err) {
    return unavailable(err);
  }
}

export const DOCTOR_PAYMENT_STATUSES: DoctorPaymentStatus[] = [
  "PAID",
  "PARTIALLY PAID",
  "UNPAID",
];

export function parseDoctorPaymentStatus(raw: unknown): DoctorPaymentStatus | null {
  const text = toText(raw).toUpperCase().replace(/_/g, " ");
  if (text === "ALL" || !text) return null;
  return DOCTOR_PAYMENT_STATUSES.includes(text as DoctorPaymentStatus)
    ? (text as DoctorPaymentStatus)
    : null;
}
