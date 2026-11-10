/*
 * Doctor figures check — READ-ONLY.
 *
 * Database context : LiveDB_ACE
 * Allowed scope    : SELECT only. Nothing here writes to any table.
 * How to use       : File > Open > this file, then press Execute (F5).
 *                    One result grid, about 22 rows. Screenshot it and send it.
 *
 * For a different doctor or date range, change the three values on the DECLARE
 * line only.
 */

USE [LiveDB_ACE];
GO

DECLARE @DoctorId int = 9938, @From date = '2026-01-01', @To date = '2026-11-10';

WITH v AS (
    SELECT amount, discamount, ewtamount, netamount, balance, cvamount, cramount,
           dmamount, docdate, fullname
    FROM dbo.vwVouchersPayableMstrList
    WHERE FK_psDatacenter = @DoctorId
      AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'
      AND docdate >= @From
      AND docdate <  DATEADD(DAY, 1, @To)
      AND ISNULL(postflag, 0) = 1
      AND ISNULL(cancelflag, 0) = 0
      AND ISNULL(deleteflag, 0) = 0
)
SELECT CAST(1 AS int) AS n, CAST(N'doctor_name' AS nvarchar(40)) AS metric,
       CAST(ISNULL((SELECT MAX(fullname) FROM dbo.vwVouchersPayableMstrList
                    WHERE FK_psDatacenter = @DoctorId
                      AND UPPER(LTRIM(RTRIM(description))) = N'DOCTORS'),
                   N'NO VOUCHER ROWS FOR THIS FK_psDatacenter') AS nvarchar(4000)) AS value
UNION ALL SELECT 2,  N'vouchers_in_window',      CAST(COUNT(*) AS nvarchar(4000)) FROM v
UNION ALL SELECT 3,  N'first_voucher_date',      CONVERT(nvarchar(40), MIN(docdate), 23) FROM v
UNION ALL SELECT 4,  N'last_voucher_date',       CONVERT(nvarchar(40), MAX(docdate), 23) FROM v
UNION ALL SELECT 5,  N'total_professional_fees', CONVERT(nvarchar(40), CAST(COALESCE(SUM(amount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 6,  N'total_discounts',         CONVERT(nvarchar(40), CAST(COALESCE(SUM(discamount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 7,  N'total_ewt',               CONVERT(nvarchar(40), CAST(COALESCE(SUM(ewtamount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 8,  N'total_deductions',        CONVERT(nvarchar(40), CAST(COALESCE(SUM(discamount), 0) + COALESCE(SUM(ewtamount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 9,  N'total_net_payable',       CONVERT(nvarchar(40), CAST(COALESCE(SUM(netamount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 10, N'total_applied_inferred',  CONVERT(nvarchar(40), CAST(COALESCE(SUM(CASE
        WHEN netamount IS NULL OR balance IS NULL THEN 0
        WHEN netamount - balance < 0 THEN 0
        ELSE netamount - balance
    END), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 11, N'outstanding_balance',     CONVERT(nvarchar(40), CAST(COALESCE(SUM(balance), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 12, N'total_check_voucher',     CONVERT(nvarchar(40), CAST(COALESCE(SUM(cvamount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 13, N'total_cash_receipt',      CONVERT(nvarchar(40), CAST(COALESCE(SUM(cramount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 14, N'total_debit_memo',        CONVERT(nvarchar(40), CAST(COALESCE(SUM(dmamount), 0) AS decimal(19,4)), 2) FROM v
UNION ALL SELECT 15, N'paid_vouchers',           CAST(COUNT(*) AS nvarchar(4000)) FROM v WHERE ISNULL(balance, 0) <= 0
UNION ALL SELECT 16, N'partially_paid_vouchers', CAST(COUNT(*) AS nvarchar(4000)) FROM v WHERE ISNULL(balance, 0) > 0 AND balance < netamount
UNION ALL SELECT 17, N'unpaid_vouchers',         CAST(COUNT(*) AS nvarchar(4000)) FROM v WHERE ISNULL(balance, 0) > 0 AND (netamount IS NULL OR balance >= netamount)
UNION ALL SELECT 18, N'has_docno_column',    CASE WHEN COL_LENGTH(N'dbo.vwVouchersPayableMstrList', N'docno')   IS NULL THEN N'NO'  ELSE N'YES' END
UNION ALL SELECT 19, N'has_docnum_column',   CASE WHEN COL_LENGTH(N'dbo.vwVouchersPayableMstrList', N'docnum')  IS NULL THEN N'NO'  ELSE N'YES' END
UNION ALL SELECT 20, N'has_pk_trxno_column', CASE WHEN COL_LENGTH(N'dbo.vwVouchersPayableMstrList', N'PK_TRXNO') IS NULL THEN N'NO'  ELSE N'YES' END
UNION ALL SELECT 21, N'view_column_count', CAST(COUNT(*) AS nvarchar(4000))
    FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = N'dbo' AND TABLE_NAME = N'vwVouchersPayableMstrList'
UNION ALL SELECT 22, N'missing_required_columns',
    CAST(COALESCE((SELECT STRING_AGG(r.col, N', ')
                   FROM (VALUES (N'PK_TRXNO'), (N'docnum'), (N'docdate'), (N'fullname'),
                                (N'FK_psDatacenter'), (N'description'), (N'amount'),
                                (N'discrate'), (N'discamount'), (N'ewtrate'), (N'ewtamount'),
                                (N'netamount'), (N'balance'), (N'vatamount'), (N'cvamount'),
                                (N'cramount'), (N'dmamount'), (N'postflag'), (N'cancelflag'),
                                (N'deleteflag'), (N'terms'), (N'remarks')) AS r(col)
                   WHERE COL_LENGTH(N'dbo.vwVouchersPayableMstrList', r.col) IS NULL),
                  N'none') AS nvarchar(4000))
ORDER BY n;
GO
