/*
  ACE Results Portal — link a Doctor account to its hospital payroll identity

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script on startup.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    - Adds dbo.users.his_datacenter_id: the LiveDB_ACE FK_psDatacenter value
      (for example 9938 for Dr. McArthur Salonga) for the doctor who owns this
      Portal login. It is the only key the Payments page is allowed to use.
    - Only doctor accounts use it. Staff, patient and administrator rows keep it NULL.
    - LiveDB_ACE owns the payable vouchers. This column stores the identifier only;
      nothing is copied, cached or written back, and the two databases are never
      joined — the amounts are read SELECT-only, at request time.
    - A doctor account without this value sees "not linked yet" on Payments and no
      figures at all, so a wrong or missing link can never show one doctor's fees
      to another doctor.

  Until this runs, PATCH /api/users/{id} rejects HIS datacenter IDs and
  GET /api/physician/payments answers status=unmapped.

  Rollback (manual):
    ALTER TABLE dbo.users DROP COLUMN his_datacenter_id;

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

IF COL_LENGTH(N'dbo.users', N'his_datacenter_id') IS NULL
BEGIN
  ALTER TABLE dbo.users ADD his_datacenter_id INT NULL;
END
GO
