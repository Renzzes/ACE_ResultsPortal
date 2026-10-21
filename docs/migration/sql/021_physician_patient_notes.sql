/*
  ACE Results Portal — Doctor notes on a patient (Doctor Portal > Patient > Notes)

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Creates dbo.physician_patient_notes: rich-text notes a doctor writes about a patient.
    - Notes are private to the authoring doctor (the API only returns the caller's own notes).
    - body_html is sanitized by the API before it is stored; body_text is a plain-text copy
      used for previews.
    - Deleting a note sets deleted_at (soft delete) so audit history stays intact.

  Until this runs, the Notes tab shows "Doctor notes are not set up yet" and no note is saved.

  Rollback (manual):
    DROP TABLE dbo.physician_patient_notes;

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

IF OBJECT_ID(N'dbo.patients', N'U') IS NULL OR OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.patients and dbo.users are required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

IF OBJECT_ID(N'dbo.physician_patient_notes', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.physician_patient_notes (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_physician_patient_notes PRIMARY KEY,
    patient_id INT NOT NULL
      CONSTRAINT FK_physician_patient_notes_patient REFERENCES dbo.patients(id),
    physician_id INT NOT NULL
      CONSTRAINT FK_physician_patient_notes_physician REFERENCES dbo.users(id),
    body_html NVARCHAR(MAX) NOT NULL,
    body_text NVARCHAR(MAX) NULL,
    created_at DATETIMEOFFSET NOT NULL
      CONSTRAINT DF_physician_patient_notes_created DEFAULT SYSDATETIMEOFFSET(),
    updated_at DATETIMEOFFSET NOT NULL
      CONSTRAINT DF_physician_patient_notes_updated DEFAULT SYSDATETIMEOFFSET(),
    deleted_at DATETIMEOFFSET NULL
  );
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_physician_patient_notes_patient_physician'
    AND object_id = OBJECT_ID(N'dbo.physician_patient_notes')
)
BEGIN
  CREATE INDEX IX_physician_patient_notes_patient_physician
    ON dbo.physician_patient_notes (patient_id, physician_id, deleted_at)
    INCLUDE (created_at, updated_at);
END
GO
