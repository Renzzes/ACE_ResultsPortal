/*
  READ-ONLY DISCOVERY SCRIPT — portal permissions + the doctor email source
  -------------------------------------------------------------------------
  Two questions to answer:
    A. Can the Portal's own login (ace_results_his_ro) actually SELECT from
       LiveDB_ACE? The deployed Payments page reports "could not be reached",
       and this login is the prime suspect.
    B. dbo.psDatacenter has an email column. FK_psDatacenter points at it. Can
       the Admin doctor search prefill Email from there, and how many doctors
       actually have one?

  SCOPE: SELECT only. No writes. No DDL. Nothing here changes a single row.
  DATABASE CONTEXT: LiveDB_ACE. Run top to bottom in one SSMS window on 198.15.0.201.

  REVISION 2 — the first run returned "Invalid column name 'name'" twice, in
  GRID 7 and GRID 9. That answer was useful: dbo.psDatacenter has no column
  called name, so the payee name cannot come from there. Names keep coming from
  vwVouchersPayableMstrList.fullname, which is already proven. GRID 6B now
  enumerates the real name-like columns from metadata instead of guessing, and
  the email counts moved onto columns that exist.
*/

USE [LiveDB_ACE];
GO
PRINT '=== Portal permissions + doctor email source — SELECT only ===';
GO

/* ---------------------------------------------------------------------------
   GRID 1 — every principal in LiveDB_ACE whose name contains 'his', 'ro',
            'portal' or 'ace', with its type. Confirms ace_results_his_ro
            exists as a database user here.
   ------------------------------------------------------------------------- */
SELECT
    name,
    type_desc,
    authentication_type_desc,
    default_schema_name,
    create_date,
    modify_date
FROM sys.database_principals
WHERE name LIKE '%his%' OR name LIKE '%ace%' OR name LIKE '%portal%'
   OR name LIKE '%_ro' OR name LIKE '%read%'
ORDER BY name;
GO

/* ---------------------------------------------------------------------------
   GRID 2 — the roles ace_results_his_ro belongs to inside LiveDB_ACE.
            db_datareader here would be enough; an empty grid means the login
            can connect but cannot read, which is exactly "could not be
            reached" on the Payments page.
   ------------------------------------------------------------------------- */
SELECT
    dp.name  AS db_user,
    rm.name  AS role_name,
    rm.type_desc AS role_type
FROM sys.database_principals dp
LEFT JOIN sys.database_role_members members ON members.member_principal_id = dp.principal_id
LEFT JOIN sys.database_principals rm ON rm.principal_id = members.role_principal_id
WHERE dp.name = 'ace_results_his_ro';
GO

/* ---------------------------------------------------------------------------
   GRID 3 — every explicit permission granted or denied to that user, and on
            what. A schema-level SELECT also covers the view.
   ------------------------------------------------------------------------- */
SELECT
    dp.name        AS grantee,
    per.permission_name,
    per.state_desc,
    OBJECT_SCHEMA_NAME(per.major_id) AS object_schema,
    OBJECT_NAME(per.major_id)        AS object_name,
    per.class_desc
FROM sys.database_permissions per
JOIN sys.database_principals dp ON dp.principal_id = per.grantee_principal_id
WHERE dp.name = 'ace_results_his_ro'
ORDER BY per.class_desc, object_name;
GO

/* ---------------------------------------------------------------------------
   GRID 4 — what the other logins can read, for comparison. If BizBox's own
            reporting login has db_datareader and ours has nothing, the fix is
            the same membership.
   ------------------------------------------------------------------------- */
SELECT
    dp.name AS db_user,
    rm.name AS role_name
FROM sys.database_principals dp
JOIN sys.database_role_members members ON members.member_principal_id = dp.principal_id
JOIN sys.database_principals rm ON rm.principal_id = members.role_principal_id
WHERE dp.type_desc IN ('SQL_USER', 'WINDOWS_GROUP')
ORDER BY dp.name, rm.name;
GO

/* ---------------------------------------------------------------------------
   GRID 5 — the full column list of dbo.psDatacenter (76 columns). This is the
            payee master FK_psDatacenter points at, and it holds email.
   ------------------------------------------------------------------------- */
SELECT
    c.column_id,
    c.name       AS column_name,
    ty.name      AS type_name,
    c.max_length,
    c.is_nullable
FROM sys.columns c
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
WHERE c.object_id = OBJECT_ID('dbo.psDatacenter')
ORDER BY c.column_id;
GO

/* ---------------------------------------------------------------------------
   GRID 6 — which candidate key / name / contact columns really exist on
            psDatacenter, so the join can be written against confirmed names.
   ------------------------------------------------------------------------- */
SELECT
    name AS column_name,
    COL_LENGTH('dbo.psDatacenter', name) AS defined_or_null
FROM (VALUES
    ('PK_psDatacenter'), ('psDatacenterID'), ('DatacenterID'), ('ID'),
    ('name'), ('FullName'), ('fullnam'), ('namet'), ('companyname'),
    ('email'), ('sdemail'), ('premail'), ('mobilephone'), ('mobilephone2'),
    ('othercontact'), ('prcontactperson'), ('sdcontactperson'),
    ('FK_mscVendorTypes'), ('isDied'), ('deleteflag'), ('cancelflag'), ('postflag')
) probe (name)
ORDER BY column_name;
GO

/* ---------------------------------------------------------------------------
   GRID 6B — instead of guessing, ask metadata which psDatacenter columns look
             like a name, an email or a phone. Nothing here can error, because
             it reads sys.columns rather than naming columns that may not
             exist. Paste this grid: it settles whether a doctor name lives in
             psDatacenter at all, and under what spelling.
   ------------------------------------------------------------------------- */
SELECT
    c.column_id,
    c.name   AS column_name,
    ty.name  AS type_name,
    c.max_length,
    CASE
        WHEN LOWER(c.name) LIKE '%name%'  THEN 'name-like'
        WHEN LOWER(c.name) LIKE '%mail%'  THEN 'email-like'
        WHEN LOWER(c.name) LIKE '%phone%' OR LOWER(c.name) LIKE '%mobile%' THEN 'phone-like'
        ELSE ''
    END AS matches
FROM sys.columns c
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
WHERE c.object_id = OBJECT_ID('dbo.psDatacenter')
  AND (LOWER(c.name) LIKE '%name%' OR LOWER(c.name) LIKE '%mail%'
       OR LOWER(c.name) LIKE '%phone%' OR LOWER(c.name) LIKE '%mobile%')
ORDER BY c.column_id;
GO

/* ---------------------------------------------------------------------------
   GRID 7 — email + mobile coverage across the doctors that actually have
            DOCTORS vouchers. Only counts how many rows are non-blank; no
            personal values are listed. Uses the four contact columns that
            check-026 GRID 7 already proved exist.
   ------------------------------------------------------------------------- */
SELECT
    COUNT(*)                                            AS doctor_payables_ids,
    SUM(CASE WHEN d.row_found = 1 THEN 1 ELSE 0 END)   AS matched_in_psDatacenter,
    SUM(CASE WHEN d.email_text <> '' THEN 1 ELSE 0 END)  AS with_email,
    SUM(CASE WHEN d.mobile_text <> '' THEN 1 ELSE 0 END) AS with_mobile
FROM (
    SELECT
        v.FK_psDatacenter,
        CASE WHEN p.PK_psDatacenter IS NULL THEN 0 ELSE 1 END AS row_found,
        ISNULL(LTRIM(RTRIM(p.email)), '')                      AS email_text,
        ISNULL(LTRIM(RTRIM(p.mobilephone)), '')                AS mobile_text
    FROM (
        SELECT DISTINCT FK_psDatacenter
        FROM dbo.vwVouchersPayableMstrList
        WHERE FK_psDatacenter IS NOT NULL
          AND UPPER(LTRIM(RTRIM(description))) = 'DOCTORS'
          AND ISNULL(postflag, 0) = 1
          AND ISNULL(cancelflag, 0) = 0
          AND ISNULL(deleteflag, 0) = 0
    ) v
    LEFT JOIN dbo.psDatacenter p ON p.PK_psDatacenter = v.FK_psDatacenter
) d;
GO

/* ---------------------------------------------------------------------------
   GRID 8 — the same three numbers the Payments page uses, and the same two
            numbers without the posted/cancelled/deleted filter. This proves
            whether the Admin directory count must match the ledger filter —
            for Dr. Salonga the ledger window was 151 vouchers.
   ------------------------------------------------------------------------- */
SELECT
    COUNT(*)                          AS all_doctors_rows,
    SUM(CASE WHEN ISNULL(postflag, 0) = 1
              AND ISNULL(cancelflag, 0) = 0
              AND ISNULL(deleteflag, 0) = 0 THEN 1 ELSE 0 END) AS ledger_visible_rows
FROM dbo.vwVouchersPayableMstrList
WHERE FK_psDatacenter = 9938
  AND UPPER(LTRIM(RTRIM(description))) = 'DOCTORS';
GO

/* ---------------------------------------------------------------------------
   GRID 9 — one sample payee row for FK 9938 and 1005, so the shape of the
            contact fields can be seen rather than guessed. Column names here
            are the ones check-026 GRID 7 proved exist; no name column is
            selected because psDatacenter has none.
   ------------------------------------------------------------------------- */
SELECT
    PK_psDatacenter,
    email,
    mobilephone,
    sdemail,
    premail
FROM dbo.psDatacenter
WHERE PK_psDatacenter IN (9938, 1005);
GO

PRINT '=== Done. SELECT only — no rows were changed. ===';
GO
