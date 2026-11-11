/*
  ACE Results Portal — accountability photo when a patient opens a result

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    1. Extends dbo.audit_logs CK_audit_logs_action with two dedicated actions:
         identity_capture           a patient's photo was stored for a document unlock
         identity_capture_declined  the patient did not provide one (reason in details)
       All existing actions are kept. The constraint is dropped and re-created only when it
       does not already allow identity_capture_declined, so re-running is a no-op.
    2. Creates dbo.identity_captures: one row per document unlock grant.
         status pending  -> written at unlock (POST /portal/verify)
                captured -> a JPEG was stored (encrypted) for that grant
                declined -> the patient declined or the camera was unavailable (decline_reason)
       A row still pending means neither happened; the review screen shows it as "missing".
       The photo itself is a file in IDENTITY_EVIDENCE_ROOT, AES-256-GCM encrypted, random name.
       file_key is set to NULL and image_purged_at stamped when retention removes the photo;
       the row stays.
       patient_id / result_id use ON DELETE SET NULL so this table never blocks a patient or
       result deletion; patient_his_id and result_label keep the record readable afterwards.

  Until this script runs, unlocking works exactly as before and the portal does not ask for a
  photo (the API reports identityCapture = "unavailable").

  Rollback (manual, destroys the evidence index; delete the files under IDENTITY_EVIDENCE_ROOT
  separately):
    DROP TABLE dbo.identity_captures;
    -- and re-create CK_audit_logs_action from 001 only after deleting audit rows that use the
    -- two new actions.

  Safe to re-run (object and definition guards).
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

IF OBJECT_ID(N'dbo.audit_logs', N'U') IS NULL OR OBJECT_ID(N'dbo.results', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.audit_logs and dbo.results are required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

/* 1. Audit actions ------------------------------------------------------------------------ */
IF EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_audit_logs_action'
    AND parent_object_id = OBJECT_ID(N'dbo.audit_logs')
    AND definition NOT LIKE N'%identity_capture_declined%'
)
BEGIN
  ALTER TABLE dbo.audit_logs DROP CONSTRAINT CK_audit_logs_action;
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_audit_logs_action' AND parent_object_id = OBJECT_ID(N'dbo.audit_logs')
)
BEGIN
  ALTER TABLE dbo.audit_logs ADD CONSTRAINT CK_audit_logs_action CHECK (action IN (
    N'login', N'logout', N'upload', N'edit', N'delete', N'view',
    N'download', N'access_denied', N'access_code_regen',
    N'identity_capture', N'identity_capture_declined'
  ));
END
GO

/* 2. dbo.identity_captures ------------------------------------------------------------------ */
IF OBJECT_ID(N'dbo.identity_captures', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.identity_captures (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_identity_captures PRIMARY KEY,
    grant_id CHAR(22) NOT NULL,
    patient_id INT NULL,
    patient_his_id NVARCHAR(64) NOT NULL,
    result_id INT NULL,
    result_label NVARCHAR(260) NOT NULL,
    session_public_id CHAR(22) NULL,
    status VARCHAR(16) NOT NULL,
    decline_reason VARCHAR(32) NULL,
    file_key NVARCHAR(100) NULL,
    sha256 CHAR(64) NULL,
    size_bytes INT NULL,
    unlock_ip_address NVARCHAR(64) NOT NULL,
    unlock_user_agent NVARCHAR(512) NULL,
    capture_ip_address NVARCHAR(64) NULL,
    capture_user_agent NVARCHAR(512) NULL,
    unlocked_at DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_identity_captures_unlocked_at DEFAULT (SYSDATETIMEOFFSET()),
    resolved_at DATETIMEOFFSET(7) NULL,
    image_purged_at DATETIMEOFFSET(7) NULL,
    CONSTRAINT UQ_identity_captures_grant UNIQUE (grant_id),
    CONSTRAINT CK_identity_captures_status CHECK (status IN ('pending', 'captured', 'declined')),
    CONSTRAINT CK_identity_captures_decline_reason CHECK (
      (status = 'declined' AND decline_reason IN (
        'user_declined', 'permission_denied', 'no_camera', 'insecure_context',
        'unsupported', 'camera_error', 'upload_failed'))
      OR (status <> 'declined' AND decline_reason IS NULL)
    ),
    CONSTRAINT CK_identity_captures_file CHECK (
      status = 'captured' OR (file_key IS NULL AND sha256 IS NULL AND size_bytes IS NULL)
    ),
    CONSTRAINT FK_identity_captures_patient FOREIGN KEY (patient_id)
      REFERENCES dbo.patients (id) ON DELETE SET NULL,
    CONSTRAINT FK_identity_captures_result FOREIGN KEY (result_id)
      REFERENCES dbo.results (id) ON DELETE SET NULL
  );
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_identity_captures_patient_his_id' AND object_id = OBJECT_ID(N'dbo.identity_captures')
)
  CREATE INDEX IX_identity_captures_patient_his_id
    ON dbo.identity_captures (patient_his_id, unlocked_at DESC);
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_identity_captures_retention' AND object_id = OBJECT_ID(N'dbo.identity_captures')
)
  CREATE INDEX IX_identity_captures_retention
    ON dbo.identity_captures (status, resolved_at)
    INCLUDE (file_key);
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_identity_captures_patient_daily' AND object_id = OBJECT_ID(N'dbo.identity_captures')
)
  CREATE INDEX IX_identity_captures_patient_daily
    ON dbo.identity_captures (patient_id, status, resolved_at);
GO
