/*
  ACE Results Portal — admin-managed "Promotions and Updates" carousel for the Patient Portal

  MANUAL EXECUTION ONLY.
  Cursor / the application MUST NOT run this script.

  Target:
    ACE_ResultsPortal

  DO NOT execute against LiveDB_ACE.
  DO NOT execute against ShanScheduler.
  DO NOT execute against CodeGeneratorDB.
  DO NOT execute against ACE_PatientPortal.

  This migration:
    Creates dbo.promotions — the banner slides the Admin "Promotions and Updates" page uploads and
    the Patient Portal dashboard carousel rotates. The slide IS the image: the promo copy is designed
    into the artwork, so the row stores a title (used as the accessible name and the admin list label)
    and the image itself, not a body.

    image_data_url holds the admin-uploaded banner as a data: URL (server caps it at ~1.5 MB of
    characters, JPG/PNG/WebP only, downscaled in the browser) so the portal renders the slide without
    a file-storage round trip — the same approach dbo.hospital_doctors uses for profile photos.

    There is deliberately no link target, no expiry and no audience targeting: announcements already
    cover text to a chosen audience, and this table only ever shows on the patient dashboard.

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

IF OBJECT_ID(N'dbo.promotions', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.promotions (
    id             INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_promotions PRIMARY KEY,
    title          NVARCHAR(150) NOT NULL,
    image_data_url NVARCHAR(MAX) NOT NULL,
    is_active      BIT NOT NULL CONSTRAINT DF_promotions_is_active DEFAULT (1),
    sort_order     INT NOT NULL CONSTRAINT DF_promotions_sort_order DEFAULT (0),
    created_at     DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_promotions_created_at DEFAULT (SYSDATETIMEOFFSET()),
    updated_at     DATETIMEOFFSET(7) NOT NULL CONSTRAINT DF_promotions_updated_at DEFAULT (SYSDATETIMEOFFSET())
  );

  CREATE INDEX IX_promotions_active_sort
    ON dbo.promotions (is_active, sort_order, id);
END
GO
