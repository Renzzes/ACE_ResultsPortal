/*
  ACE Results Portal — location tag on result-open photos, and portal feature switches

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  Run 031_identity_captures.sql first.

  This migration:
    1. Adds a location tag to dbo.identity_captures. Recorded with each photo:
         location_status        captured | denied | unavailable | timeout | unsupported
         latitude, longitude    DECIMAL(9,6), only when captured
         location_accuracy_m    the device's own accuracy estimate in metres
         location_recorded_at   when the device took the fix
       The position is reported by the patient's device (browser geolocation). It is evidence
       of what the device said, not a verified location. A photo without a location is still
       accepted; the status records why there is none. Existing rows stay NULL ("not asked").
    2. Creates dbo.portal_settings: hospital-wide switches for the patient portal, edited by
       administrators under Roles & Permissions. First key:
         patient_messages_enabled   1 = patients see Messages (default when no row exists)
                                    0 = the patient Messages page and its API are turned off

  Until this script runs, photos are stored without a location and patient Messages stay on.

  Rollback (manual):
    ALTER TABLE dbo.identity_captures DROP CONSTRAINT CK_identity_captures_location;
    ALTER TABLE dbo.identity_captures DROP COLUMN location_recorded_at, location_accuracy_m,
      longitude, latitude, location_status;
    DROP TABLE dbo.portal_settings;

  Safe to re-run (column, constraint and object guards).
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

IF OBJECT_ID(N'dbo.identity_captures', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.identity_captures is required. Run 031_identity_captures.sql first.', 1;
END
GO

/* 1. Location tag ------------------------------------------------------------------------- */
IF COL_LENGTH(N'dbo.identity_captures', N'location_status') IS NULL
  ALTER TABLE dbo.identity_captures ADD location_status VARCHAR(16) NULL;
GO
IF COL_LENGTH(N'dbo.identity_captures', N'latitude') IS NULL
  ALTER TABLE dbo.identity_captures ADD latitude DECIMAL(9,6) NULL;
GO
IF COL_LENGTH(N'dbo.identity_captures', N'longitude') IS NULL
  ALTER TABLE dbo.identity_captures ADD longitude DECIMAL(9,6) NULL;
GO
IF COL_LENGTH(N'dbo.identity_captures', N'location_accuracy_m') IS NULL
  ALTER TABLE dbo.identity_captures ADD location_accuracy_m INT NULL;
GO
IF COL_LENGTH(N'dbo.identity_captures', N'location_recorded_at') IS NULL
  ALTER TABLE dbo.identity_captures ADD location_recorded_at DATETIMEOFFSET(7) NULL;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_identity_captures_location' AND parent_object_id = OBJECT_ID(N'dbo.identity_captures')
)
  ALTER TABLE dbo.identity_captures ADD CONSTRAINT CK_identity_captures_location CHECK (
    (location_status IS NULL AND latitude IS NULL AND longitude IS NULL)
    OR (location_status = 'captured'
        AND latitude IS NOT NULL AND longitude IS NOT NULL
        AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
    OR (location_status IN ('denied', 'unavailable', 'timeout', 'unsupported')
        AND latitude IS NULL AND longitude IS NULL)
  );
GO

/* 2. dbo.portal_settings ------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.portal_settings', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.portal_settings (
    setting_key NVARCHAR(64) NOT NULL CONSTRAINT PK_portal_settings PRIMARY KEY,
    enabled BIT NOT NULL,
    updated_by_id INT NULL,
    updated_by_name NVARCHAR(200) NULL,
    updated_at DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_portal_settings_updated_at DEFAULT (SYSDATETIMEOFFSET()),
    CONSTRAINT CK_portal_settings_key CHECK (setting_key IN (N'patient_messages_enabled'))
  );
END
GO
