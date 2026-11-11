/*
  ACE Results Portal — government ID (front and back) reviewed at portal registration

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  Run 031_identity_captures.sql first (this script also carries its two audit actions, so
  running 032 alone is safe, but 031 creates the capture table).

  This migration:
    1. Extends dbo.audit_logs CK_audit_logs_action with:
         identity_document_upload   a registrant uploaded the front and back of an ID
         identity_document_review   Medical Records approved or rejected a submission
       keeping every existing action including the two from 031. Re-created only when the
       current definition does not already allow identity_document_review.
    2. Creates dbo.patient_identity_documents. One submission = two rows (front, back) with
       the same submission_id. review_status:
         pending     waiting for a reviewer (reviewable once a portal account exists for the
                     HIS id; the API derives that from dbo.patients, there is no flag to set)
         approved    a reviewer accepted it; images are deleted after the configured grace
                     period (IDENTITY_DOCUMENT_APPROVED_RETENTION_HOURS, default 24)
         rejected    a reviewer rejected it with a reason the patient sees at sign-in; images
                     deleted after IDENTITY_DOCUMENT_REJECTED_RETENTION_DAYS (default 7)
         superseded  replaced by a newer upload before review; images deleted at once
         expired     the registration was never completed; images deleted after 24 hours
       After deletion file_key is NULL and images_deleted_at is stamped. sha256, size,
       verdict, reason, reviewer (id and name at the time) and all times are kept.
       patient_id uses ON DELETE SET NULL so this table never blocks a patient deletion;
       patient_his_id keeps the record attributable afterwards.
       The images are files under IDENTITY_DOCUMENT_ROOT, AES-256-GCM encrypted, random names.

  Until this script runs, POST /portal/register answers 503 (registration requires the ID
  step), sign-in for existing accounts is unchanged, and the review queue reports
  "unavailable".

  Rollback (manual; delete files under IDENTITY_DOCUMENT_ROOT separately):
    DROP TABLE dbo.patient_identity_documents;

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

IF OBJECT_ID(N'dbo.audit_logs', N'U') IS NULL OR OBJECT_ID(N'dbo.patients', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.audit_logs and dbo.patients are required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

/* 1. Audit actions ------------------------------------------------------------------------ */
IF EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_audit_logs_action'
    AND parent_object_id = OBJECT_ID(N'dbo.audit_logs')
    AND definition NOT LIKE N'%identity_document_review%'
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
    N'identity_capture', N'identity_capture_declined',
    N'identity_document_upload', N'identity_document_review'
  ));
END
GO

/* 2. dbo.patient_identity_documents --------------------------------------------------------- */
IF OBJECT_ID(N'dbo.patient_identity_documents', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.patient_identity_documents (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_patient_identity_documents PRIMARY KEY,
    submission_id CHAR(22) NOT NULL,
    patient_his_id NVARCHAR(64) NOT NULL,
    patient_id INT NULL,
    side VARCHAR(8) NOT NULL,
    content_type VARCHAR(16) NOT NULL,
    sha256 CHAR(64) NOT NULL,
    size_bytes INT NOT NULL,
    file_key NVARCHAR(100) NULL,
    review_status VARCHAR(16) NOT NULL,
    review_reason NVARCHAR(500) NULL,
    reviewed_by_id INT NULL,
    reviewed_by_name NVARCHAR(200) NULL,
    reviewed_at DATETIMEOFFSET(7) NULL,
    submitted_at DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_patient_identity_documents_submitted_at DEFAULT (SYSDATETIMEOFFSET()),
    submitted_ip_address NVARCHAR(64) NOT NULL,
    submitted_user_agent NVARCHAR(512) NULL,
    images_deleted_at DATETIMEOFFSET(7) NULL,
    CONSTRAINT UQ_patient_identity_documents_side UNIQUE (submission_id, side),
    CONSTRAINT CK_patient_identity_documents_side CHECK (side IN ('front', 'back')),
    CONSTRAINT CK_patient_identity_documents_type CHECK (content_type IN ('image/jpeg', 'image/png')),
    CONSTRAINT CK_patient_identity_documents_status CHECK (
      review_status IN ('pending', 'approved', 'rejected', 'superseded', 'expired')
    ),
    CONSTRAINT CK_patient_identity_documents_reviewed CHECK (
      (review_status IN ('approved', 'rejected') AND reviewed_at IS NOT NULL AND reviewed_by_name IS NOT NULL)
      OR review_status NOT IN ('approved', 'rejected')
    ),
    CONSTRAINT CK_patient_identity_documents_reject_reason CHECK (
      review_status <> 'rejected' OR LEN(review_reason) >= 3
    ),
    CONSTRAINT FK_patient_identity_documents_patient FOREIGN KEY (patient_id)
      REFERENCES dbo.patients (id) ON DELETE SET NULL
    /* reviewed_by_id has no foreign key on purpose: users -> patients -> this table plus
       users -> this table would be two cascade paths (error 1785), and NO ACTION would block
       deleting a staff account. reviewed_by_name keeps the reviewer readable either way. */
  );
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_patient_identity_documents_his' AND object_id = OBJECT_ID(N'dbo.patient_identity_documents')
)
  CREATE INDEX IX_patient_identity_documents_his
    ON dbo.patient_identity_documents (patient_his_id, submitted_at DESC)
    INCLUDE (review_status, submission_id);
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_patient_identity_documents_queue' AND object_id = OBJECT_ID(N'dbo.patient_identity_documents')
)
  CREATE INDEX IX_patient_identity_documents_queue
    ON dbo.patient_identity_documents (review_status, submitted_at)
    INCLUDE (file_key, reviewed_at);
GO
