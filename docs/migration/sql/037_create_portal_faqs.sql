/*
  ACE Results Portal — admin-managed FAQs for the Patient Portal

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    Creates dbo.faqs — the question list the Admin "FAQs" page edits and the Patient Portal dashboard
    shows. A patient opens one row in a dialog, so the answer is plain text with no markup column and
    no rich-text rendering: whatever an admin types is shown as written.

    question and answer are both required — an entry with no answer would open an empty dialog.

  Safe to re-run (IF OBJECT_ID guard).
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

IF OBJECT_ID(N'dbo.faqs', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.faqs (
    id         INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_faqs PRIMARY KEY,
    question   NVARCHAR(300) NOT NULL,
    answer     NVARCHAR(2000) NOT NULL,
    is_active  BIT NOT NULL CONSTRAINT DF_faqs_is_active DEFAULT (1),
    sort_order INT NOT NULL CONSTRAINT DF_faqs_sort_order DEFAULT (0),
    created_at DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_faqs_created_at DEFAULT (SYSDATETIMEOFFSET()),
    updated_at DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_faqs_updated_at DEFAULT (SYSDATETIMEOFFSET())
  );

  CREATE INDEX IX_faqs_active_sort
    ON dbo.faqs (is_active, sort_order, id);
END
GO
