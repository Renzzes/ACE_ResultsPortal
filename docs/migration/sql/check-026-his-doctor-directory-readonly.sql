/*
  READ-ONLY DISCOVERY SCRIPT — LiveDB_ACE physician directory
  ------------------------------------------------------------
  Purpose: before the Admin "New doctor" dialog can search LiveDB_ACE for a doctor's
  name and pre-fill First name / Last name / Email, we must confirm three facts:
    1. which login the portal uses, and whether that login can actually SELECT the payables view
    2. the real 28 columns of dbo.vwVouchersPayableMstrList (is there an email/contact column?)
    3. whether FK_psDatacenter -> fullname is a clean one-name-per-doctor lookup

  SCOPE: SELECT only. No writes. No DDL. Nothing in this file changes any row.
  DATABASE CONTEXT: LiveDB_ACE (other teams' production database).
  Run it top to bottom in SSMS, in a single New Query window connected to 198.15.0.201.
*/

USE [LiveDB_ACE];
GO
PRINT '=== LiveDB_ACE physician directory check — SELECT only ===';
GO

/* ---------------------------------------------------------------------------
   GRID 1 — who is running this, and in which database
   ------------------------------------------------------------------------- */
SELECT
    @@SERVERNAME                    AS server_name,
    DB_NAME()                       AS current_database,
    SUSER_SNAME()                   AS login_name,
    USER_NAME()                     AS database_user,
    HAS_PERMS_BY_NAME('dbo.vwVouchersPayableMstrList', 'OBJECT', 'SELECT') AS can_select_payables_view;
GO

/* ---------------------------------------------------------------------------
   GRID 2 — does the view still exist under that exact name?
   ------------------------------------------------------------------------- */
SELECT
    s.name AS schema_name,
    v.name AS view_name,
    v.create_date,
    v.modify_date
FROM sys.views v
JOIN sys.schemas s ON s.schema_id = v.schema_id
WHERE v.name = 'vwVouchersPayableMstrList';
GO

/* ---------------------------------------------------------------------------
   GRID 3 — the portal's candidate logins, and whether each one has a user
            inside LiveDB_ACE. A login that is missing here cannot read the
            view no matter what HIS_DB_PASSWORD says.
   ------------------------------------------------------------------------- */
SELECT
    sp.name            AS server_login,
    sp.type_desc       AS login_type,
    dp.name            AS db_user_in_livedb,
    dp.type_desc       AS db_user_type,
    CASE
        WHEN dp.name IS NULL THEN 'MISSING - no user mapped in LiveDB_ACE'
        ELSE 'mapped'
    END                AS mapping_state,
    perm.state_desc    AS explicit_select_grant
FROM sys.server_principals sp
LEFT JOIN sys.database_principals dp ON dp.sid = sp.sid
OUTER APPLY (
    SELECT TOP (1) pr.state_desc
    FROM sys.database_permissions pr
    WHERE pr.major_id = OBJECT_ID('dbo.vwVouchersPayableMstrList')
      AND pr.permission_name = 'SELECT'
      AND pr.grantee_principal_id = dp.principal_id
) perm
WHERE sp.is_disabled = 0
  AND (   sp.name LIKE '%ACE%'
       OR sp.name LIKE '%portal%'
       OR sp.name LIKE '%read%'
       OR sp.name LIKE '%his%'
       OR sp.name LIKE '%bizbox%')
ORDER BY sp.name;
GO

/* ---------------------------------------------------------------------------
   GRID 4 — every role the mapped users belong to inside LiveDB_ACE
            (tells us if a reader login already holds db_datareader here)
   ------------------------------------------------------------------------- */
SELECT
    dp.name AS db_user,
    rm.name AS role_name
FROM sys.database_role_members members
JOIN sys.database_principals dp ON dp.principal_id = members.member_principal_id
JOIN sys.database_principals rm ON rm.principal_id = members.role_principal_id
WHERE dp.name LIKE '%ACE%' OR dp.name LIKE '%portal%' OR dp.name LIKE '%read%'
ORDER BY dp.name, rm.name;
GO

/* ---------------------------------------------------------------------------
   GRID 5 — the full column list of the payables view.
            This is the list that decides whether Email can be pre-filled.
   ------------------------------------------------------------------------- */
SELECT
    c.column_id,
    c.name       AS column_name,
    ty.name      AS type_name,
    c.max_length,
    c.is_nullable
FROM sys.columns c
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
WHERE c.object_id = OBJECT_ID('dbo.vwVouchersPayableMstrList')
ORDER BY c.column_id;
GO

/* ---------------------------------------------------------------------------
   GRID 6 — objects in LiveDB_ACE that look like a doctor / payee master.
            If a doctor email exists anywhere, it is probably behind one of
            these names.
   ------------------------------------------------------------------------- */
SELECT
    t.TABLE_NAME,
    t.TABLE_TYPE,
    COUNT(c.COLUMN_NAME) AS column_count
FROM INFORMATION_SCHEMA.TABLES t
LEFT JOIN INFORMATION_SCHEMA.COLUMNS c ON c.TABLE_NAME = t.TABLE_NAME
WHERE t.TABLE_NAME LIKE '%datacenter%'
   OR t.TABLE_NAME LIKE '%doctor%'
   OR t.TABLE_NAME LIKE '%physician%'
   OR t.TABLE_NAME LIKE '%payable%'
   OR t.TABLE_NAME LIKE '%employee%'
   OR t.TABLE_NAME LIKE '%supplier%'
   OR t.TABLE_NAME LIKE '%vendor%'
GROUP BY t.TABLE_NAME, t.TABLE_TYPE
ORDER BY t.TABLE_TYPE, t.TABLE_NAME;
GO

/* ---------------------------------------------------------------------------
   GRID 7 — every column in the whole database whose name mentions email or
            mobile, plus its table. Only short-named objects are interesting
            for doctors, so this is capped at the physician-ish tables.
   ------------------------------------------------------------------------- */
SELECT
    c.TABLE_NAME,
    c.COLUMN_NAME,
    c.DATA_TYPE,
    c.CHARACTER_MAXIMUM_LENGTH
FROM INFORMATION_SCHEMA.COLUMNS c
WHERE (c.COLUMN_NAME LIKE '%mail%' OR c.COLUMN_NAME LIKE '%email%'
       OR c.COLUMN_NAME LIKE '%mobile%' OR c.COLUMN_NAME LIKE '%phone%'
       OR c.COLUMN_NAME LIKE '%contact%')
  AND (   c.TABLE_NAME LIKE '%datacenter%'
       OR c.TABLE_NAME LIKE '%doctor%'
       OR c.TABLE_NAME LIKE '%physician%'
       OR c.TABLE_NAME LIKE '%payable%'
       OR c.TABLE_NAME LIKE '%employee%'
       OR c.TABLE_NAME LIKE '%mstr%')
ORDER BY c.TABLE_NAME, c.COLUMN_NAME;
GO

/* ---------------------------------------------------------------------------
   GRID 8 — the doctor directory exactly as the search would see it.
            This is the shape the Admin endpoint will use:
            DISTINCT FK_psDatacenter + fullname, description = 'DOCTORS'.
   ------------------------------------------------------------------------- */
SELECT TOP (30)
    d.FK_psDatacenter,
    d.fullname,
    d.voucher_count,
    d.last_voucher_date
FROM (
    SELECT
        p.FK_psDatacenter,
        p.fullname,
        COUNT(*)                    AS voucher_count,
        MAX(p.docdate)         AS last_voucher_date
    FROM dbo.vwVouchersPayableMstrList p
    WHERE UPPER(LTRIM(RTRIM(p.description))) = 'DOCTORS'
    GROUP BY p.FK_psDatacenter, p.fullname
) d
ORDER BY d.fullname;
GO

/* ---------------------------------------------------------------------------
   GRID 9 — totals + the duplicate-spelling risk.
            If a single FK_psDatacenter has more than one fullname spelling,
            the search must pick one deterministically.
   ------------------------------------------------------------------------- */
SELECT
    COUNT(*)                        AS distinct_datacenter_ids,
    SUM(name_variants)              AS total_name_rows,
    MAX(name_variants)              AS worst_variant_count
FROM (
    SELECT FK_psDatacenter, COUNT(DISTINCT fullname) AS name_variants
    FROM dbo.vwVouchersPayableMstrList
    WHERE UPPER(LTRIM(RTRIM(description))) = 'DOCTORS'
    GROUP BY FK_psDatacenter
) d;
GO

/* ---------------------------------------------------------------------------
   GRID 10 — the doctors that actually have more than one name spelling
   ------------------------------------------------------------------------- */
SELECT
    FK_psDatacenter,
    COUNT(DISTINCT fullname)        AS name_variants,
    STRING_AGG(fullname, ' | ') WITHIN GROUP (ORDER BY fullname) AS variants
FROM (
    SELECT DISTINCT FK_psDatacenter, fullname
    FROM dbo.vwVouchersPayableMstrList
    WHERE UPPER(LTRIM(RTRIM(description))) = 'DOCTORS'
) d
GROUP BY FK_psDatacenter
HAVING COUNT(DISTINCT fullname) > 1
ORDER BY name_variants DESC, FK_psDatacenter;
GO

/* ---------------------------------------------------------------------------
   GRID 11 — proof that a name search works and how many rows it returns
            for a partial name. Try SALONGA, then try any other surname.
   ------------------------------------------------------------------------- */
SELECT
    FK_psDatacenter,
    fullname,
    COUNT(*)                AS voucher_count,
    MIN(docdate)       AS first_voucher_date,
    MAX(docdate)       AS last_voucher_date
FROM dbo.vwVouchersPayableMstrList
WHERE UPPER(LTRIM(RTRIM(description))) = 'DOCTORS'
  AND fullname LIKE '%SALONGA%'
GROUP BY FK_psDatacenter, fullname
ORDER BY fullname;
GO

/* ---------------------------------------------------------------------------
   GRID 12 — the portal's own accounts: what role values exist and how many
             of each are linked to a LiveDB_ACE datacenter id.
             Reads ACE_ResultsPortal only — SELECT only, no cross-database
             join, nothing written to LiveDB_ACE.
   ------------------------------------------------------------------------- */
SELECT
    role,
    COUNT(*)                                                    AS accounts,
    SUM(CASE WHEN his_datacenter_id IS NULL THEN 0 ELSE 1 END)   AS linked_to_his,
    SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END)               AS active
FROM ACE_ResultsPortal.dbo.users
GROUP BY role
ORDER BY role;
GO

/* ---------------------------------------------------------------------------
   GRID 13 — the known doctor logins, so the link can be eyeballed against
             GRID 8 / GRID 11.
   ------------------------------------------------------------------------- */
SELECT
    id,
    username,
    first_name,
    last_name,
    email,
    role,
    his_datacenter_id
FROM ACE_ResultsPortal.dbo.users
WHERE username IN (N'doctest', N'mcarthur')
ORDER BY username;
GO

PRINT '=== Done. SELECT only — no rows were changed. ===';
GO
