/*
  ACE Results Portal — curated "Our Doctors" directory (Profile + Specialty)

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    Creates dbo.hospital_doctors, the list the Admin "Our Doctors" page edits and the
    Patient Portal "Our Doctors" container renders. Only profile and specialty are stored:
    full_name, specialty and photo_data_url. There is deliberately no schedule, contact,
    FK_psDatacenter or users link — a doctor removed from here keeps their portal account,
    and an account in dbo.users does not appear here unless an admin adds them.

    photo_data_url holds the admin-uploaded image as a data: URL (server caps it at ~700 KB,
    JPG/PNG/WebP only) so the portal can render the avatar without a file-storage round trip.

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

IF OBJECT_ID(N'dbo.hospital_doctors', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.hospital_doctors (
    id             INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_hospital_doctors PRIMARY KEY,
    full_name      NVARCHAR(150) NOT NULL,
    specialty      NVARCHAR(120) NOT NULL,
    photo_data_url NVARCHAR(MAX) NULL,
    is_active      BIT NOT NULL CONSTRAINT DF_hospital_doctors_is_active DEFAULT (1),
    sort_order     INT NOT NULL CONSTRAINT DF_hospital_doctors_sort_order DEFAULT (0),
    created_at     DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_hospital_doctors_created_at DEFAULT (SYSDATETIMEOFFSET()),
    updated_at     DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_hospital_doctors_updated_at DEFAULT (SYSDATETIMEOFFSET())
  );

  CREATE INDEX IX_hospital_doctors_active_sort
    ON dbo.hospital_doctors (is_active, sort_order, id);
END
GO
