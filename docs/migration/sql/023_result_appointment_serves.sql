/*
  ACE Results Portal — Get Result appointment serve log
  (Staff Desk > Today's Appointments > "View All Appointments")

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Creates dbo.result_appointment_serves: one row per Get Result appointment the
      staff desk actually handed over (the result was printed or downloaded for it).
    - ShanScheduler owns the appointment and its GR- priority number; it keeps no
      record of the handover, so the Portal records it here.
    - appointment_kind + appointment_id mirror dbo.ExaminationAppointments in
      ShanScheduler. They are never joined across databases: ACEPortal_Reader only
      has SELECT rights, and the merge happens in the API.
    - patient_name, request_type and appointment_reference are copied in at serve
      time so the history page still reads correctly if the result or appointment
      is later changed, archived or removed.
    - A GR- row is served once: the unique key makes a second print/download for the
      same appointment a no-op instead of a duplicate history row.

  Until this runs, the desk queue keeps showing served appointments and
  GET /api/dashboard/appointments/get-result answers 503.

  Rollback (manual):
    DROP TABLE dbo.result_appointment_serves;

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

IF OBJECT_ID(N'dbo.results', N'U') IS NULL OR OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
  THROW 50002, 'dbo.results and dbo.users are required. Run 001_create_database_and_schema.sql first.', 1;
END
GO

IF OBJECT_ID(N'dbo.result_appointment_serves', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.result_appointment_serves (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_result_appointment_serves PRIMARY KEY,
    appointment_kind NVARCHAR(16) NOT NULL,
    appointment_id NVARCHAR(64) NOT NULL,
    appointment_reference NVARCHAR(64) NOT NULL,
    patient_his_id NVARCHAR(64) NULL,
    patient_name NVARCHAR(200) NOT NULL,
    request_type NVARCHAR(32) NOT NULL,
    result_id INT NULL
      CONSTRAINT FK_result_appointment_serves_result REFERENCES dbo.results(id)
      ON DELETE SET NULL,
    department_code NVARCHAR(32) NULL,
    served_by_user_id INT NULL
      CONSTRAINT FK_result_appointment_serves_user REFERENCES dbo.users(id)
      ON DELETE SET NULL,
    served_by_name NVARCHAR(200) NULL,
    action NVARCHAR(16) NOT NULL,
    ip_address NVARCHAR(64) NOT NULL,
    created_at DATETIMEOFFSET(7) NOT NULL
      CONSTRAINT DF_result_appointment_serves_created DEFAULT (SYSDATETIMEOFFSET()),
    CONSTRAINT CK_result_appointment_serves_kind CHECK (appointment_kind IN (N'exam', N'clinic')),
    CONSTRAINT CK_result_appointment_serves_action CHECK (action IN (N'download', N'print')),
    CONSTRAINT UQ_result_appointment_serves_appointment
      UNIQUE (appointment_kind, appointment_id)
  );
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_result_appointment_serves_created_at'
    AND object_id = OBJECT_ID(N'dbo.result_appointment_serves')
)
BEGIN
  CREATE INDEX IX_result_appointment_serves_created_at
    ON dbo.result_appointment_serves (created_at DESC)
    INCLUDE (appointment_reference, patient_name, department_code);
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_result_appointment_serves_department'
    AND object_id = OBJECT_ID(N'dbo.result_appointment_serves')
)
BEGIN
  CREATE INDEX IX_result_appointment_serves_department
    ON dbo.result_appointment_serves (department_code, created_at DESC);
END
GO
