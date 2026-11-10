import { Router } from "express";
import { physicianPaymentsRepo, usersRepo } from "@workspace/db";
import { requireAuth, requireRole } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { hospitalTodayIso } from "../lib/portal-appointments";
import type {
  DoctorPaymentMonthRow,
  DoctorPaymentStatus,
  DoctorPaymentSummaryRow,
  DoctorPaymentVoucherRow,
} from "@workspace/db";
import type { Request, Response } from "express";

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const HIS_LINK_SCHEMA_MSG =
  "Doctor payment records need docs/migration/sql/025_user_his_datacenter_id.sql run against ACE_ResultsPortal before an account can be linked to the hospital payroll record.";

const UNMAPPED_MSG =
  "This account is not linked to a hospital payroll record yet. Ask an administrator to set the HIS Datacenter ID on the account.";

const UNAVAILABLE_MSG =
  "Payment records are temporarily unavailable. LiveDB_ACE could not be reached.";

function csvText(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function parsePage(raw: unknown, fallback: number): number {
  const value = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function parseLimit(raw: unknown): number {
  const value = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(value) || value < 1) return 10;
  return Math.min(value, 100);
}

/** Defaults to the current hospital year so the page always opens on real figures. */
function parseRange(req: Request): { ok: true; from: string; to: string } | { ok: false; error: string } {
  const today = hospitalTodayIso();
  const from = typeof req.query.from === "string" ? req.query.from.trim() : `${today.slice(0, 4)}-01-01`;
  const to = typeof req.query.to === "string" ? req.query.to.trim() : today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return { ok: false, error: "from and to must be YYYY-MM-DD dates" };
  }
  if (to < from) {
    return { ok: false, error: "to must not be before from" };
  }
  if (Number(from.slice(0, 4)) < 2000) {
    return { ok: false, error: "from must be year 2000 or later" };
  }
  return { ok: true, from, to };
}

function formatTransaction(row: DoctorPaymentVoucherRow) {
  return {
    transactionId: row.transactionId,
    voucherNo: row.voucherNo,
    voucherDate: row.voucherDate,
    grossAmount: row.grossAmount,
    discountRate: row.discountRate,
    discountAmount: row.discountAmount,
    ewtRate: row.ewtRate,
    ewtAmount: row.ewtAmount,
    netAmount: row.netAmount,
    outstandingBalance: row.outstandingBalance,
    appliedAmount: row.appliedAmount,
    transactionType: row.transactionType,
    remarks: row.remarks,
    terms: row.terms,
    inputTax: row.inputTax,
    checkVoucherAmount: row.checkVoucherAmount,
    cashReceiptAmount: row.cashReceiptAmount,
    debitMemoAmount: row.debitMemoAmount,
    paymentStatus: row.paymentStatus,
  };
}

const CSV_HEADER = [
  "Voucher No",
  "Voucher Date",
  "Gross Amount",
  "Discount",
  "EWT",
  "Net Amount",
  "Applied",
  "Balance",
  "Status",
  "Terms",
  "Remarks",
];

function buildCsv(rows: DoctorPaymentVoucherRow[]): string {
  const lines = [CSV_HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.voucherNo,
        row.voucherDate,
        row.grossAmount.toFixed(2),
        row.discountAmount.toFixed(2),
        row.ewtAmount.toFixed(2),
        row.netAmount.toFixed(2),
        row.appliedAmount.toFixed(2),
        row.outstandingBalance.toFixed(2),
        row.paymentStatus,
        row.terms,
        row.remarks,
      ]
        .map(csvText)
        .join(","),
    );
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

type DoctorResolution =
  | { ok: true; datacenterId: number; status: DoctorPaymentStatus | null }
  | { ok: false; reason: "unconfigured" | "unmapped" };

/**
 * The key is always read from the signed-in account. Nothing in the request can
 * name another doctor, so one doctor can never reach another's vouchers.
 */
async function resolveDoctor(req: Request): Promise<DoctorResolution> {
  if (!(await usersRepo.hisDatacenterIdColumnExists())) {
    return { ok: false, reason: "unconfigured" };
  }
  const datacenterId = await usersRepo.findHisDatacenterId(req.user!.userId);
  if (datacenterId === null) return { ok: false, reason: "unmapped" };
  return { ok: true, datacenterId, status: physicianPaymentsRepo.parseDoctorPaymentStatus(req.query.status) };
}

router.get(
  "/physician/payments",
  requireAuth,
  requireRole("physician"),
  async (req, res): Promise<void> => {
    const range = parseRange(req);
    if (!range.ok) {
      res.status(400).json({ error: range.error });
      return;
    }
    const page = parsePage(req.query.page, 1);
    const limit = parseLimit(req.query.limit);
    const emptyPayload = {
      from: range.from,
      to: range.to,
      page,
      limit,
      total: 0,
      transactions: [],
      summary: null,
      monthly: [],
    };

    const resolved = await resolveDoctor(req);
    if (!resolved.ok) {
      if (resolved.reason === "unconfigured") {
        res.status(503).json({ status: "unconfigured", error: HIS_LINK_SCHEMA_MSG });
        return;
      }
      res.json({ status: "unmapped", error: UNMAPPED_MSG, ...emptyPayload });
      return;
    }

    const query = {
      datacenterId: resolved.datacenterId,
      status: resolved.status,
      fromDate: range.from,
      toDate: range.to,
    };

    if (String(req.query.format ?? "").toLowerCase() === "csv") {
      const all = await physicianPaymentsRepo.listDoctorPaymentVouchers({
        ...query,
        page: 1,
        limit: physicianPaymentsRepo.MAX_PAGE_SIZE,
      });
      if (!all.ok) {
        res.status(503).json({ status: "unavailable", error: UNAVAILABLE_MSG });
        return;
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="professional-fees-${range.from}-to-${range.to}.csv"`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.send(buildCsv(all.rows));
      return;
    }

    const [list, summary, monthly] = await Promise.all([
      physicianPaymentsRepo.listDoctorPaymentVouchers({ ...query, page, limit }),
      physicianPaymentsRepo.summarizeDoctorPayments(query),
      physicianPaymentsRepo.monthlyDoctorPayments(query),
    ]);

    const failed = [list, summary, monthly].find((result) => !result.ok);
    if (failed && !failed.ok) {
      if (!failed.ok && failed.detail) {
        logger.warn(
          { detail: failed.detail, reason: failed.reason, datacenterId: resolved.datacenterId },
          "Physician payments query failed against LiveDB_ACE",
        );
      }
      res.json({
        status: failed.reason === "unconfigured" ? "unmapped" : "unavailable",
        error: failed.reason === "unconfigured" ? UNMAPPED_MSG : UNAVAILABLE_MSG,
        ...emptyPayload,
      });
      return;
    }

    res.json({
      status: "ok",
      from: range.from,
      to: range.to,
      page,
      limit,
      total: list.ok ? list.total : 0,
      transactions: list.ok ? list.rows.map(formatTransaction) : [],
      summary: summary.ok ? summary.value : null,
      monthly: monthly.ok ? monthly.value.map((row) => ({ ...row })) : [],
    });
  },
);

/** One voucher, still scoped to the caller's own hospital payroll identity. */
router.get(
  "/physician/payments/:transactionId",
  requireAuth,
  requireRole("physician"),
  async (req, res): Promise<void> => {
    const transactionId = Number.parseInt(String(req.params.transactionId), 10);
    if (!Number.isFinite(transactionId) || transactionId <= 0) {
      res.status(400).json({ error: "transactionId must be a positive number" });
      return;
    }
    const resolved = await resolveDoctor(req);
    if (!resolved.ok) {
      if (resolved.reason === "unconfigured") {
        res.status(503).json({ status: "unconfigured", error: HIS_LINK_SCHEMA_MSG });
        return;
      }
      res.json({ status: "unmapped", error: UNMAPPED_MSG, transaction: null });
      return;
    }

    const detail = await physicianPaymentsRepo.findDoctorPaymentVoucher({
      datacenterId: resolved.datacenterId,
      transactionId,
    });
    if (!detail.ok) {
      res.status(503).json({ status: "unavailable", error: UNAVAILABLE_MSG });
      return;
    }
    if (!detail.value) {
      res.status(404).json({ error: "Payment record not found" });
      return;
    }
    res.json({ status: "ok", transaction: formatTransaction(detail.value) });
  },
);

export default router;
