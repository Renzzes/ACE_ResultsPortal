/*
  ACE Results Portal — Patient Portal access expiry for results (Admin > Results Management)

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Creates dbo.result_portal_expiry: one optional row per result.
        duration_days: portal access ends this many days after the result's release date.
        expires_at:    portal access ends at this exact time (takes precedence over duration_days).
    - After expiry the patient can no longer list, unlock or download that result in the
      Patient Portal. Staff and doctors keep full access. Nothing is archived or deleted.
    - Rows are removed automatically when their result is deleted (ON DELETE CASCADE).

  Until this runs, no result expires and the admin expiry action reports that setup is needed.

  Rollback (manual):
    DROP TABLE dbo.result_portal_expiry;

  Safe to re-run (OBJECT_ID guards).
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

IF OBJECT_ID(N'dbo.results', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.results is required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

IF OBJECT_ID(N'dbo.result_portal_expiry', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.result_portal_expiry (
    result_id INT NOT NULL CONSTRAINT PK_result_portal_expiry PRIMARY KEY
      CONSTRAINT FK_result_portal_expiry_result REFERENCES dbo.results(id) ON DELETE CASCADE,
    duration_days INT NULL CONSTRAINT CK_result_portal_expiry_days CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 3650),
    expires_at DATETIMEOFFSET NULL,
    set_by_user_id INT NULL,
    set_at DATETIMEOFFSET NOT NULL CONSTRAINT DF_result_portal_expiry_set_at DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT CK_result_portal_expiry_has_rule CHECK (duration_days IS NOT NULL OR expires_at IS NOT NULL)
  );
END
GO
