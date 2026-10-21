/*
  ACE Results Portal — Patient-visible physician result comments

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Adds dbo.result_reviews.patient_visible (BIT, default 0)
    - Safe default: internal doctor comments remain private until explicitly shared

  Rollback (manual):
    ALTER TABLE dbo.result_reviews DROP CONSTRAINT DF_result_reviews_patient_visible;
    ALTER TABLE dbo.result_reviews DROP COLUMN patient_visible;

  Safe to re-run (IF COL_LENGTH guard).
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

IF OBJECT_ID(N'dbo.result_reviews', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.result_reviews is required. Run 014_result_reviews.sql first.', 1;
END
GO

IF COL_LENGTH(N'dbo.result_reviews', N'patient_visible') IS NULL
BEGIN
  ALTER TABLE dbo.result_reviews
    ADD patient_visible BIT NOT NULL
      CONSTRAINT DF_result_reviews_patient_visible DEFAULT (0);
END
GO
