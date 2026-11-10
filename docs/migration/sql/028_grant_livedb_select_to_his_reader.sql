/*
  028 — Give the Portal's read-only HIS login SELECT permission in LiveDB_ACE
  -------------------------------------------------------------------------
  PROVEN ROOT CAUSE, captured from E:\ACERPTS\logs\service.log on 2026-11-10
  after commit 89769e6 (the build now deployed to E:\ACERPTS\app, which logs the
  real SQL reason instead of hiding it):

    The SELECT permission was denied on the object 'vwVouchersPayableMstrList',
    database 'LiveDB_ACE', schema 'dbo'.

  So the login, the password, the server and the database name are all correct —
  the Portal connects successfully and is then refused read access. No code
  change can fix that; the hospital database has to grant it.

  WHAT THIS SCRIPT DOES
    Adds SELECT permission for one existing database user on the four LiveDB_ACE
    objects the Portal reads. It is a permission change, not a data change.

  WHAT IT DOES NOT DO
    No table, column, index or row is created, altered, dropped or written.
    No data is inserted, updated or deleted. No login is created. No server role
    is granted. The Portal still has no write path into LiveDB_ACE, and its code
    stays SELECT-only by design.

  SCOPE OF THE RESULTING ACCESS
    Read-only, on exactly four objects, for exactly one user.

  RUN IN SSMS AS A LIVEDB_ACE ADMINISTRATOR, NOT AS THE PORTAL.
  Database context: LiveDB_ACE.

  IF THE NAME IS DIFFERENT
    The Portal's HIS login name is the value of HIS_DB_USER in E:\ACERPTS\app\.env
    (a name, not a secret). check-026 GRID 3 found exactly one mapped candidate,
    ace_results_his_ro. If HIS_DB_USER says otherwise, replace that name in
    STEP 1 and in the four GRANT lines of STEP 3 — nowhere else.
*/

USE [LiveDB_ACE];
GO

PRINT '=== 028 — read-only HIS grants for ace_results_his_ro ===';
GO

/* ---------------------------------------------------------------------------
   STEP 1 — does this user exist in LiveDB_ACE? If this grid is empty, stop:
            the Portal is connecting with a name that has no user here, and the
            GRANTs below will fail with "User or role not found".
   ------------------------------------------------------------------------- */
SELECT
    name                AS grantee,
    type_desc           AS grantee_type,
    default_schema_name AS default_schema,
    create_date
FROM sys.database_principals
WHERE name = 'ace_results_his_ro';
GO

/* ---------------------------------------------------------------------------
   STEP 2 — the four objects the Portal reads, and whether each is present.
            vwVouchersPayableMstrList  Payments page + Admin doctor search
            vwPatientMstrList          Returning-patient verification
            vwReportPatientProfile     split names, date of birth, mobile
            psPatRegisters             registration lookup
            A missing object is reported here, never created.
   ------------------------------------------------------------------------- */
SELECT
    wanted.object_name,
    CASE WHEN o.object_id IS NULL THEN 'MISSING IN THIS DATABASE' ELSE 'present' END AS state,
    o.type_desc
FROM (VALUES
    (N'vwVouchersPayableMstrList'),
    (N'vwPatientMstrList'),
    (N'vwReportPatientProfile'),
    (N'psPatRegisters')
) wanted (object_name)
LEFT JOIN sys.objects o
       ON o.name = wanted.object_name
      AND o.schema_id = SCHEMA_ID(N'dbo')
ORDER BY wanted.object_name;
GO

/* ---------------------------------------------------------------------------
   STEP 3 — the grants. One object, one permission each. Re-running is
            harmless: the same SELECT permission is simply re-recorded.
   ------------------------------------------------------------------------- */
GRANT SELECT ON dbo.vwVouchersPayableMstrList TO ace_results_his_ro;
GO
GRANT SELECT ON dbo.vwPatientMstrList TO ace_results_his_ro;
GO
GRANT SELECT ON dbo.vwReportPatientProfile TO ace_results_his_ro;
GO
GRANT SELECT ON dbo.psPatRegisters TO ace_results_his_ro;
GO

/* ---------------------------------------------------------------------------
   STEP 4 — proof. Paste this grid back.
   ------------------------------------------------------------------------- */
SELECT
    dp.name  AS grantee,
    per.permission_name,
    per.state_desc,
    SCHEMA_NAME(o.schema_id) + '.' + o.name AS object_name,
    o.type_desc
FROM sys.database_permissions per
JOIN sys.database_principals dp ON dp.principal_id = per.grantee_principal_id
JOIN sys.objects o ON o.object_id = per.major_id
WHERE dp.name = 'ace_results_his_ro'
ORDER BY object_name;
GO

/* ---------------------------------------------------------------------------
   STEP 5 — deliberately NOT granted
            dbo.psDatacenter holds doctor email and mobile. If the Admin doctor
            search is later asked to prefill Email from it, that object gets its
            own single SELECT grant at that time — not before.
   ------------------------------------------------------------------------- */
PRINT 'Done. Four SELECT grants only. No rows changed, no write access given.';
GO
