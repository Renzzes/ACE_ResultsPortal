/*
  ACE Results Portal — link a Doctor account to its ShanScheduler doctor

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Adds dbo.users.scheduler_doctor_id: the ShanScheduler dbo.Doctors.ID value
      (for example DOC-3001) for the doctor who owns this Portal login.
    - Only doctor accounts use it. Staff, patient and administrator rows keep it NULL.
    - ShanScheduler owns dbo.Doctors and dbo.Appointments. This column stores the
      identifier only; nothing is copied, cached or written back, and the two
      databases are never joined — the merge happens in the API.
    - A doctor account without this value sees an empty appointment list. Bookings
      for a doctor who has no Portal account simply never reach the Portal.

  Until this runs, PATCH /api/users/{id} rejects scheduler doctor IDs and
  GET /api/physician/appointments answers an empty list.

  Rollback (manual):
    ALTER TABLE dbo.users DROP COLUMN scheduler_doctor_id;

  Safe to re-run (column guard).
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

IF OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.users is required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

IF COL_LENGTH(N'dbo.users', N'scheduler_doctor_id') IS NULL
BEGIN
  ALTER TABLE dbo.users ADD scheduler_doctor_id NVARCHAR(50) NULL;
END
GO
