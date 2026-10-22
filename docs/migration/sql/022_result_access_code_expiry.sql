/*
  ACE Results Portal — Document access code expiry per result (Admin > Results Management)

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Creates dbo.result_access_code_expiry: optional code lifetime per result.
        duration_days: how many days a document access code stays valid (1-365).
        set_at:        when the admin set the lifetime.
    - A code expires at  max(results.access_code_issued_at, set_at) + duration_days.
      So setting a lifetime gives existing codes a fresh window from that moment, and a
      regenerated code always gets a full new window.
    - Results without a row keep codes that never expire.
    - Creates dbo.result_access_code_expiry_default: one row with the lifetime applied
      automatically to every newly uploaded result (NULL = never expires). Seeded with 30 days.
      Changing it does not touch existing results.
    - After expiry the patient still sees the result in the Patient Portal but must request
      a new code. Staff and doctor access is unchanged. Nothing is archived or deleted.
    - Rows are removed automatically when their result is deleted (ON DELETE CASCADE).

  Until this runs, codes never expire and the admin expiry controls report that setup is needed.

  Rollback (manual):
    DROP TABLE dbo.result_access_code_expiry_default;
    DROP TABLE dbo.result_access_code_expiry;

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

IF OBJECT_ID(N'dbo.results', N'U') IS NULL OR COL_LENGTH(N'dbo.results', N'access_code_issued_at') IS NULL
BEGIN
  THROW 50002, 'dbo.results with access_code_issued_at is required. Run 019_result_access_codes.sql first.', 1;
END
GO

IF OBJECT_ID(N'dbo.result_access_code_expiry', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.result_access_code_expiry (
    result_id INT NOT NULL CONSTRAINT PK_result_access_code_expiry PRIMARY KEY
      CONSTRAINT FK_result_access_code_expiry_result REFERENCES dbo.results(id) ON DELETE CASCADE,
    duration_days INT NOT NULL
      CONSTRAINT CK_result_access_code_expiry_days CHECK (duration_days BETWEEN 1 AND 365),
    set_by_user_id INT NULL,
    set_at DATETIMEOFFSET NOT NULL
      CONSTRAINT DF_result_access_code_expiry_set_at DEFAULT SYSDATETIMEOFFSET()
  );
END
GO

IF OBJECT_ID(N'dbo.result_access_code_expiry_default', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.result_access_code_expiry_default (
    id INT NOT NULL CONSTRAINT PK_result_access_code_expiry_default PRIMARY KEY
      CONSTRAINT CK_result_access_code_expiry_default_single CHECK (id = 1),
    duration_days INT NULL
      CONSTRAINT CK_result_access_code_expiry_default_days CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 365),
    set_by_user_id INT NULL,
    set_at DATETIMEOFFSET NOT NULL
      CONSTRAINT DF_result_access_code_expiry_default_set_at DEFAULT SYSDATETIMEOFFSET()
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM dbo.result_access_code_expiry_default WHERE id = 1)
BEGIN
  INSERT INTO dbo.result_access_code_expiry_default (id, duration_days) VALUES (1, 30);
END
GO
