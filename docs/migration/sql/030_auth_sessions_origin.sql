/*
  ACE Results Portal — record where each sign-in session was opened

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Adds dbo.auth_sessions.ip_address NVARCHAR(64) NULL: the client IP that opened the
      session, as resolved by the API's single trusted resolver (CF-Connecting-IP from the
      local tunnel connector, never a client-written X-Forwarded-For entry).
    - Adds dbo.auth_sessions.user_agent NVARCHAR(512) NULL: the browser's User-Agent at
      sign-in, truncated to 512 characters.
    - Both are written at login. A refresh fills them only while they are still NULL
      (sessions opened before this script ran); it never overwrites an existing origin.
    - Existing rows stay NULL until their next refresh. Nothing is backfilled or guessed.

  The API detects the columns at startup. Until this script runs, sessions are created
  exactly as before and no origin is stored. Restart the ACE Results Portal service after
  running it so the API picks the columns up.

  Rollback (manual):
    ALTER TABLE dbo.auth_sessions DROP COLUMN user_agent;
    ALTER TABLE dbo.auth_sessions DROP COLUMN ip_address;

  Safe to re-run (column guards).
*/

USE [ACE_ResultsPortal];
GO

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF DB_NAME() <> N'ACE_ResultsPortal'
BEGIN
  THROW 50001, 'This script must run in ACE_ResultsPortal only.', 1;
END
GO

IF OBJECT_ID(N'dbo.auth_sessions', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.auth_sessions is required. Run 002_create_auth_sessions.sql first.', 1;
END
GO

IF COL_LENGTH(N'dbo.auth_sessions', N'ip_address') IS NULL
BEGIN
  ALTER TABLE dbo.auth_sessions ADD ip_address NVARCHAR(64) NULL;
END
GO

IF COL_LENGTH(N'dbo.auth_sessions', N'user_agent') IS NULL
BEGIN
  ALTER TABLE dbo.auth_sessions ADD user_agent NVARCHAR(512) NULL;
END
GO
