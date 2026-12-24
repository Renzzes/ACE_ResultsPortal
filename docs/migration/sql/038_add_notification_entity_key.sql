/*
  ACE Results Portal — string entity keys on notifications (appointment references)

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    Adds dbo.notifications.entity_key — a nullable NVARCHAR(128) used to dedupe a notification whose
    subject is identified by a string rather than an INT identity. Appointment references
    (e.g. "APT-2026-000123:confirmed") are ShanScheduler VARCHAR keys and cannot be stored in the
    existing entity_id INT column, so the portal needs a second dedupe column to guarantee a patient
    gets exactly one bell entry per appointment status change.

    entity_id stays authoritative for integer entities (results, prescriptions, threads, promotions).
    A row uses one or the other; the dedupe read in lib/db/src/repos/notifications.ts matches both.

  Safe to re-run (COL_LENGTH guard).
*/

USE [ACE_ResultsPortal];
GO

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF DB_NAME() <> N'ACE_ResultsPortal'
BEGIN
  THROW 50002, 'This script must run in ACE_ResultsPortal only.', 1;
END
GO

IF COL_LENGTH(N'dbo.notifications', N'entity_key') IS NULL
BEGIN
  ALTER TABLE dbo.notifications ADD entity_key NVARCHAR(128) NULL;
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_notifications_recipient_type_entity_key'
    AND object_id = OBJECT_ID(N'dbo.notifications')
)
BEGIN
  CREATE INDEX IX_notifications_recipient_type_entity_key
    ON dbo.notifications (recipient_user_id, type, entity_key);
END
GO
