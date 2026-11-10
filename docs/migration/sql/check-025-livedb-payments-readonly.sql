/*
 * CHECK script for migration 025 — READ-ONLY.
 *
 * Database context : LiveDB_ACE  (hospital-owned; the portal never writes here)
 * Allowed scope    : SELECT only. Every statement below is a SELECT.
 * Purpose          : prove dbo.vwVouchersPayableMstrList has the columns the
 *                    Payments page reads, confirm each doctor's
 *                    FK_psDatacenter, and reproduce the exact figures the page
 *                    shows so the two can be compared line for line.
 *
 * Run in SSMS against LiveDB_ACE. Nothing here changes any hospital table.
 */

USE [LiveDB_ACE];
GO

/* 1. Does the view exist, and what is it actually called column-for-column? */
SELECT
    TABLE_CATALOG   AS database_name,
    TABLE_SCHEMA    AS schema_name,
    TABLE_NAME      AS view_name,
    TABLE_TYPE      AS object_type
FROM INFORMATION_SCHEMA.VIEWS
WHERE TABLE_SCHEMA = N'dbo'
  AND TABLE_NAME = N'vwVouchersPayableMstrList';
GO

/* 2. Column inventory. The portal orders vouchers by "docno" when the view has
      it, otherwise "docnum", otherwise PK_TRXNO — check which one this view uses. */
SELECT
    COLUMN_NAME,
    ORDINAL_POSITION,
    DATA_TYPE,
    CHARACTER_MAXIMUM_LENGTH,
    NUMERIC_PRECISION,
    NUMERIC_SCALE,
    IS_NULLABLE
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = N'dbo'
  AND TABLE_NAME = N'vwVouchersPayableMstrList'
ORDER BY ORDINAL_POSITION;
GO

/* 3. Every column the Payments page reads must be present. A missing name here
      is the single most likely cause of an empty or failing page. */
WITH required(column_name) AS (
    SELECT v FROM (VALUES
        (N'PK_TRXNO'), (N'docnum'), (N'docdate'), (N'fullname'),
        (N'FK_psDatacenter'), (N'description'), (N'amount'),
        (N'discrate'), (N'discamount'), (N'ewtrate'), (N'ewtamount'),
        (N'netamount'), (N'balance'), (N'vatamount'),
        (N'cvamount'), (N'cramount'), (N'dmamount'),
        (N'postflag'), (N'cancelflag'), (N'deleteflag'), (N'terms'), (N'remarks')
    ) AS t(v)
)
SELECT
    r.column_name,
    CASE WHEN c.COLUMN_NAME IS NULL THEN N'MISSING' ELSE N'present' END AS status
FROM required r
LEFT JOIN INFORMATION_SCHEMA.COLUMNS c
       ON c.TABLE_SCHEMA = N'dbo'
      AND c.TABLE_NAME = N'vwVouchersPayableMstrList'
      AND c.COLUMN_NAME = r.column_name
ORDER BY status, r.column_name;
GO

/* 4. Confirm the payroll key for the example doctor and list every doctor the
      view can report, so an admin can set the right FK_psDatacenter on each
      portal account (dbo.users.his_datacenter_id in ACE_ResultsPortal). */
SELECT
    FK_psDatacenter,
    fullname,
    COUNT(*)                    AS posted_doctor_vouchers_all_time,
    MIN(docdate)                AS first_voucher_date,
    MAX(docdate)                AS last_voucher_date
FROM dbo.vwVouchersPayableMstrList
WHERE UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0
GROUP BY FK_psDatacenter, fullname
ORDER BY fullname;
GO

/* 5. Reproduce the dashboard cards for one doctor over one window.
      This is the same WHERE the portal builds, with 9938 = Dr. McArthur Salonga
      and the window 2026-01-01 .. 2026-11-10. The amounts must match the page. */
SELECT
    COUNT(*)                                                            AS total_vouchers,
    COALESCE(SUM(amount), 0)                                            AS total_professional_fees,
    COALESCE(SUM(discamount), 0)                                        AS total_discounts,
    COALESCE(SUM(ewtamount), 0)                                         AS total_ewt,
    COALESCE(SUM(discamount), 0) + COALESCE(SUM(ewtamount), 0)          AS total_deductions,
    COALESCE(SUM(netamount), 0)                                         AS total_net_payable,
    COALESCE(SUM(CASE
        WHEN netamount IS NULL OR balance IS NULL THEN 0
        WHEN netamount - balance < 0 THEN 0
        ELSE netamount - balance
    END), 0)                                                            AS total_applied_inferred,
    COALESCE(SUM(balance), 0)                                           AS outstanding_balance,
    COALESCE(SUM(cvamount), 0)                                          AS total_check_voucher,
    COALESCE(SUM(cramount), 0)                                          AS total_cash_receipt,
    COALESCE(SUM(dmamount), 0)                                          AS total_debit_memo
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0;
GO

/* 6. Accounting identity checks. Both must return zero rows for the figures to
      be internally consistent: fees less deductions must equal net payable, and
      no voucher may report an applied amount that exceeds its own net payable. */
SELECT
    docnum,
    amount,
    discamount,
    ewtamount,
    netamount,
    amount - discamount - ewtamount AS fees_less_deductions
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0
  AND ABS(amount - discamount - ewtamount - netamount) > 0.01;
GO

SELECT
    docnum,
    netamount,
    balance,
    netamount - balance AS applied_inferred
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0
  AND (balance > netamount OR netamount - balance < 0);
GO

/* 7. The transaction table as the page orders it, first page of six.
      "Showing 1 to 6 of 28 transactions" must match row count and this order. */
SELECT
    PK_TRXNO,
    docnum,
    docdate,
    fullname,
    amount,
    discrate,
    discamount,
    ewtrate,
    ewtamount,
    netamount,
    balance,
    CASE
        WHEN netamount IS NULL OR balance IS NULL THEN 0
        WHEN netamount - balance < 0 THEN 0
        ELSE netamount - balance
    END AS applied_inferred,
    CASE
        WHEN ISNULL(balance, 0) <= 0 THEN N'PAID'
        WHEN balance < netamount     THEN N'PARTIALLY PAID'
        ELSE N'UNPAID'
    END AS payment_status,
    terms,
    remarks
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0
ORDER BY docdate DESC, docnum DESC
OFFSET 0 ROWS FETCH NEXT 6 ROWS ONLY;
GO

/* 8. Monthly breakdown by voucher date. The view carries no disbursement date,
      so a month here is when the voucher was issued, not when cash moved. */
SELECT
    YEAR(docdate)                  AS payment_year,
    MONTH(docdate)                 AS payment_month,
    DATENAME(MONTH, docdate)       AS month_name,
    COUNT(*)                       AS total_vouchers,
    COALESCE(SUM(amount), 0)       AS gross_amount,
    COALESCE(SUM(discamount), 0)   AS total_discount,
    COALESCE(SUM(ewtamount), 0)    AS total_ewt,
    COALESCE(SUM(netamount), 0)    AS net_payable,
    COALESCE(SUM(CASE
        WHEN netamount IS NULL OR balance IS NULL THEN 0
        WHEN netamount - balance < 0 THEN 0
        ELSE netamount - balance
    END), 0)                       AS applied_inferred,
    COALESCE(SUM(balance), 0)      AS outstanding_balance
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0
GROUP BY YEAR(docdate), MONTH(docdate), DATENAME(MONTH, docdate)
ORDER BY payment_year, payment_month;
GO

/* 9. Status split, so a filter chosen on the page can be checked on its own. */
SELECT
    CASE
        WHEN ISNULL(balance, 0) <= 0 THEN N'PAID'
        WHEN balance < netamount     THEN N'PARTIALLY PAID'
        ELSE N'UNPAID'
    END                            AS payment_status,
    COUNT(*)                       AS vouchers,
    COALESCE(SUM(netamount), 0)    AS net_payable,
    COALESCE(SUM(balance), 0)      AS outstanding_balance
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
  AND ISNULL(postflag, 0) = 1
  AND ISNULL(cancelflag, 0) = 0
  AND ISNULL(deleteflag, 0) = 0
GROUP BY
    CASE
        WHEN ISNULL(balance, 0) <= 0 THEN N'PAID'
        WHEN balance < netamount     THEN N'PARTIALLY PAID'
        ELSE N'UNPAID'
    END
ORDER BY payment_status;
GO

/* 10. Rows the page deliberately hides, listed so their exclusion is a decision
       rather than a surprise: an unposted, cancelled or deleted voucher. */
SELECT
    ISNULL(postflag, 0)    AS postflag,
    ISNULL(cancelflag, 0)  AS cancelflag,
    ISNULL(deleteflag, 0)  AS deleteflag,
    COUNT(*)               AS vouchers
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
  AND docdate >= '2026-01-01'
  AND docdate <  DATEADD(DAY, 1, '2026-11-10')
GROUP BY ISNULL(postflag, 0), ISNULL(cancelflag, 0), ISNULL(deleteflag, 0)
ORDER BY vouchers DESC;
GO
