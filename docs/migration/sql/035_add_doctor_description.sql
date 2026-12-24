/*
  ACE Results Portal — add the doctor Description to the curated "Our Doctors" directory

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    Adds dbo.hospital_doctors.description (NVARCHAR(2000), nullable) — the free-text profile an
    admin writes on the "Our Doctors" page and the patient sees in the "Read Description" dialog.
    NULL means "no description yet"; nothing is backfilled and no existing column is touched.

  Requires migration 034 (dbo.hospital_doctors) to have been run first. If the table is missing
  this script says so and does nothing.

  Safe to re-run (COL_LENGTH guard).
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

IF OBJECT_ID(N'dbo.hospital_doctors', N'U') IS NULL
BEGIN
  THROW 50002, 'Run 034_create_hospital_doctors.sql first — dbo.hospital_doctors does not exist.', 1;
END
GO

IF COL_LENGTH(N'dbo.hospital_doctors', N'description') IS NULL
BEGIN
  ALTER TABLE dbo.hospital_doctors
    ADD description NVARCHAR(2000) NULL;
END
GO
