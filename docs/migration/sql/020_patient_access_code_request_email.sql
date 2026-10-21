/*
  ACE Results Portal — Patient "Forgot Access Code" request details

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Adds dbo.patients.access_code_request_email (NVARCHAR(255) NULL): the address the
      patient asked staff to send a new document access code to (may differ from profile email).
    - Adds dbo.patients.access_code_request_result_id (INT NULL): which document the request is for.
    - Both are cleared when staff regenerate that patient's document access code.
    - No foreign key on access_code_request_result_id: a deleted result must not block patient
      updates; the application validates ownership before using it.

  Until this runs, requests still work: the requested email is included in the admin
  notification, and staff dialogs fall back to the patient's profile email.

  Rollback (manual):
    ALTER TABLE dbo.patients DROP COLUMN access_code_request_result_id;
    ALTER TABLE dbo.patients DROP COLUMN access_code_request_email;

  Safe to re-run (IF COL_LENGTH guards).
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

IF OBJECT_ID(N'dbo.patients', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.patients is required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

IF COL_LENGTH(N'dbo.patients', N'access_code_request_email') IS NULL
BEGIN
  ALTER TABLE dbo.patients ADD access_code_request_email NVARCHAR(255) NULL;
END
GO

IF COL_LENGTH(N'dbo.patients', N'access_code_request_result_id') IS NULL
BEGIN
  ALTER TABLE dbo.patients ADD access_code_request_result_id INT NULL;
END
GO
