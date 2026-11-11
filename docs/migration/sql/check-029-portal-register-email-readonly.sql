/* ============================================================================
   check-029 — why does /api/portal/register answer 409 "email not available"?
   ----------------------------------------------------------------------------
   DATABASE CONTEXT : ACE_ResultsPortal  (the portal's own database)
   NOT LiveDB_ACE   : this script never touches the hospital database.

   READ-ONLY. SELECT statements only. No INSERT / UPDATE / DELETE / DDL.
   Run it in SSMS against ACE_ResultsPortal and paste every grid back.

   WHY THESE GRIDS
   POST /api/portal/register rejects an email before it looks at the hospital
   record. The rejecting predicate is, in code:

     lib/db/src/repos/users.ts:33    SELECT ... FROM dbo.users
                                     WHERE LOWER(email) = LOWER(@email)
     lib/db/src/repos/patients.ts:69 SELECT TOP (1) ... FROM dbo.patients
                                     WHERE LOWER(email) = LOWER(@email)

   Neither query filters on role, on is_active, or on whether the patient has a
   portal login at all. So one email held by a staff account, a doctor account,
   a deactivated account, or a staff-registered patient with no login blocks a
   patient from registering. GRID 1-4 identify which of those is your case.
   ==========================================================================*/

USE ACE_ResultsPortal;
GO

DECLARE @email NVARCHAR(255) = N'aceinformationtechdept@gmail.com';

/* --------------------------------------------------------------------------
   GRID 0 — the two tables this diagnosis depends on
   --------------------------------------------------------------------------*/
SELECT
  N'dbo.users'    AS table_name,
  CASE WHEN OBJECT_ID(N'dbo.users',    N'U') IS NULL THEN N'MISSING' ELSE N'present' END AS state,
  (SELECT COUNT(*) FROM dbo.users)    AS row_count
UNION ALL
SELECT
  N'dbo.patients',
  CASE WHEN OBJECT_ID(N'dbo.patients', N'U') IS NULL THEN N'MISSING' ELSE N'present' END,
  (SELECT COUNT(*) FROM dbo.patients);
PRINT N'=== GRID 0 — tables ===';
GO

/* --------------------------------------------------------------------------
   GRID 1 — every dbo.users row that owns this email, exactly as the app sees it
   Expect: 0 rows if the email is genuinely free.
   Any row here IS the reason for the 409.
   --------------------------------------------------------------------------*/
DECLARE @email NVARCHAR(255) = N'aceinformationtechdept@gmail.com';
SELECT
  u.id,
  u.username,
  u.role,
  u.is_active,
  LTRIM(RTRIM(u.email))        AS email_trimmed,
  LEN(u.email) - LEN(LTRIM(RTRIM(u.email))) AS stray_space_chars,
  u.first_name,
  u.last_name,
  u.last_login_at,
  u.created_at,
  CASE
    WHEN u.role = N'patient' AND u.is_active = 1 THEN N'a live patient login already uses this email'
    WHEN u.role = N'patient' AND u.is_active = 0 THEN N'a DEACTIVATED patient login still holds this email'
    WHEN u.role = N'physician'                    THEN N'a DOCTOR account uses this email'
    ELSE N'a STAFF account (' + u.role + N') uses this email'
  END AS why_it_blocks
FROM dbo.users AS u
WHERE LOWER(u.email) = LOWER(@email)
ORDER BY u.id;
PRINT N'=== GRID 1 — dbo.users rows holding this email ===';
GO

/* --------------------------------------------------------------------------
   GRID 2 — every dbo.patients row that owns this email
   These are hospital patients registered by staff. They may have no portal
   account at all (portal_user_id NULL) and still block registration.
   --------------------------------------------------------------------------*/
DECLARE @email NVARCHAR(255) = N'aceinformationtechdept@gmail.com';
SELECT
  p.id,
  p.patient_his_id,
  p.last_name,
  p.first_name,
  p.portal_user_id,
  CASE WHEN p.portal_user_id IS NULL
       THEN N'NO portal login — but the email check still counts this row'
       ELSE N'has a portal login (user id ' + CAST(p.portal_user_id AS NVARCHAR(20)) + N')'
  END AS portal_state,
  linked.username AS linked_username,
  linked.role     AS linked_role,
  linked.is_active AS linked_is_active,
  creator.username AS registered_by_staff,
  p.created_at
FROM dbo.patients AS p
LEFT JOIN dbo.users AS linked  ON linked.id  = p.portal_user_id
LEFT JOIN dbo.users AS creator ON creator.id = p.created_by_id
WHERE LOWER(p.email) = LOWER(@email)
ORDER BY p.id;
PRINT N'=== GRID 2 — dbo.patients rows holding this email ===';
GO

/* --------------------------------------------------------------------------
   GRID 3 — the record the patient was actually registering
   Fill in the HIS number from the registration link, then re-run only this
   grid. It shows the whole picture for that one patient.
   --------------------------------------------------------------------------*/
DECLARE @his_id NVARCHAR(64) = N'<PUT THE PATIENT HIS ID HERE>';
SELECT
  p.id,
  p.patient_his_id,
  p.last_name,
  p.first_name,
  p.email,
  p.mobile_number,
  p.portal_user_id,
  u.username  AS portal_username,
  u.role      AS portal_role,
  u.is_active AS portal_is_active,
  u.email     AS portal_email
FROM dbo.patients AS p
LEFT JOIN dbo.users AS u ON u.id = p.portal_user_id
WHERE p.patient_his_id = @his_id;
PRINT N'=== GRID 3 — one patient record and its login ===';
GO

/* --------------------------------------------------------------------------
   GRID 4 — how many emails are held by rows that are NOT a patient login
   This measures the blast radius of the unfiltered check: every number here
   is an email a patient can never register with.
   --------------------------------------------------------------------------*/
SELECT
  N'users: staff or doctor rows with an email' AS population,
  COUNT(*) AS rows_counted,
  COUNT(DISTINCT LOWER(LTRIM(RTRIM(email))))   AS distinct_emails
FROM dbo.users
WHERE role <> N'patient' AND email IS NOT NULL AND LTRIM(RTRIM(email)) <> N''
UNION ALL
SELECT
  N'users: deactivated rows with an email',
  COUNT(*),
  COUNT(DISTINCT LOWER(LTRIM(RTRIM(email))))
FROM dbo.users
WHERE is_active = 0 AND email IS NOT NULL AND LTRIM(RTRIM(email)) <> N''
UNION ALL
SELECT
  N'patients: staff-registered rows with an email',
  COUNT(*),
  COUNT(DISTINCT LOWER(LTRIM(RTRIM(email))))
FROM dbo.patients
WHERE email IS NOT NULL AND LTRIM(RTRIM(email)) <> N''
UNION ALL
SELECT
  N'patients: of those, with NO portal login',
  COUNT(*),
  COUNT(DISTINCT LOWER(LTRIM(RTRIM(email))))
FROM dbo.patients
WHERE email IS NOT NULL AND LTRIM(RTRIM(email)) <> N'' AND portal_user_id IS NULL
UNION ALL
SELECT
  N'users: patient logins with no dbo.patients row (orphans)',
  COUNT(*),
  COUNT(DISTINCT LOWER(LTRIM(RTRIM(u.email))))
FROM dbo.users AS u
WHERE u.role = N'patient'
  AND u.email IS NOT NULL AND LTRIM(RTRIM(u.email)) <> N''
  AND NOT EXISTS (SELECT 1 FROM dbo.patients AS p WHERE p.portal_user_id = u.id);
PRINT N'=== GRID 4 — blast radius of the unfiltered email check ===';
GO

/* --------------------------------------------------------------------------
   GRID 5 — prove email uniqueness is application-side only
   If no index or constraint covers email, the database will happily accept a
   duplicate; only the two SELECTs above decide who is "taken".
   --------------------------------------------------------------------------*/
SELECT
  t.name AS table_name,
  i.name AS index_name,
  i.is_unique,
  i.has_filter,
  STUFF((SELECT N',' + c.name
         FROM sys.index_columns AS ic
         JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
         FOR XML PATH(N''), TYPE).value(N'.', N'NVARCHAR(MAX)'), 1, 1, N'') AS index_columns
FROM sys.indexes AS i
JOIN sys.tables AS t ON t.object_id = i.object_id
WHERE t.name IN (N'users', N'patients')
  AND EXISTS (SELECT 1
              FROM sys.index_columns AS ic
              WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
                AND ic.column_id IN (SELECT column_id FROM sys.columns
                                     WHERE object_id = i.object_id AND name = N'email'))
ORDER BY t.name, i.index_id;
PRINT N'=== GRID 5 — any index that covers email ===';
GO

PRINT N'=== Done. SELECT only — no rows were changed. ===';
GO
