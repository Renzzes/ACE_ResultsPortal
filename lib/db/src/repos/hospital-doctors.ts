/**
 * Curated "Our Doctors" directory: profile, specialty and an optional description.
 * Distinct from his-doctors.ts (LiveDB_ACE lookup) and scheduler-doctors.ts (ShanScheduler).
 * The dbo.hospital_doctors table is created by migration 034, never at runtime; the description
 * column is added by migration 035.
 */
import { getPool, request, sql } from "../pool";

export type OurDoctor = {
  id: number;
  fullName: string;
  specialty: string;
  description: string | null;
  photoDataUrl: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

const BASE_COLUMNS = `
  id, full_name, specialty, photo_data_url, is_active, sort_order, created_at, updated_at
`;

const BASE_OUTPUT_COLUMNS = `
  INSERTED.id, INSERTED.full_name, INSERTED.specialty, INSERTED.photo_data_url,
  INSERTED.is_active, INSERTED.sort_order, INSERTED.created_at, INSERTED.updated_at
`;

function columnsFor(withDescription: boolean): string {
  return withDescription ? BASE_COLUMNS.replace(/specialty,/, "specialty, description,") : BASE_COLUMNS;
}

function outputColumnsFor(withDescription: boolean): string {
  return withDescription
    ? BASE_OUTPUT_COLUMNS.replace(/specialty,/, "specialty, INSERTED.description,")
    : BASE_OUTPUT_COLUMNS;
}

function mapDoctor(row: Record<string, unknown>): OurDoctor {
  return {
    id: Number(row.id),
    fullName: String(row.full_name ?? ""),
    specialty: String(row.specialty ?? ""),
    description: typeof row.description === "string" && row.description.trim() ? row.description.trim() : null,
    photoDataUrl: typeof row.photo_data_url === "string" && row.photo_data_url ? row.photo_data_url : null,
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at)),
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(String(row.updated_at)),
  };
}

export async function tableExists(): Promise<boolean> {
  try {
    await getPool();
    const result = await request().query(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.hospital_doctors', N'U') IS NULL THEN 0 ELSE 1 END AS present
    `);
    return Number((result.recordset[0] as { present: number }).present) === 1;
  } catch {
    return false;
  }
}

/**
 * Answer to "has migration 035 been run?". The portal must keep serving the directory while a
 * deployment waits on its manual SSMS step, so description is simply read as null until the column
 * exists. A present column is permanent and remembered; a missing one is probed again on the next
 * call, so running 035 takes effect without restarting the API — otherwise every add or edit made
 * after the migration silently drops the text until a process restart.
 */
let descriptionColumnPresent = false;

export async function hasDescriptionColumn(): Promise<boolean> {
  if (descriptionColumnPresent) return true;
  try {
    await getPool();
    const result = await request().query(`
      SELECT COL_LENGTH(N'dbo.hospital_doctors', N'description') AS len
    `);
    descriptionColumnPresent = Number((result.recordset[0] as { len: unknown }).len ?? 0) > 0;
  } catch {
    descriptionColumnPresent = false;
  }
  return descriptionColumnPresent;
}

export async function listDoctors(opts?: { activeOnly?: boolean }): Promise<OurDoctor[]> {
  if (!(await tableExists())) return [];
  await getPool();
  const activeOnly = Boolean(opts?.activeOnly);
  const result = await request().query(`
    SELECT ${columnsFor(await hasDescriptionColumn())}
    FROM dbo.hospital_doctors
    ${activeOnly ? "WHERE is_active = 1" : ""}
    ORDER BY sort_order ASC, id ASC
  `);
  return (result.recordset as Record<string, unknown>[]).map(mapDoctor);
}

export async function findDoctorById(id: number): Promise<OurDoctor | undefined> {
  if (!(await tableExists())) return undefined;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(
      `SELECT ${columnsFor(await hasDescriptionColumn())} FROM dbo.hospital_doctors WHERE id = @id`,
    );
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapDoctor(row) : undefined;
}

export async function insertDoctor(input: {
  fullName: string;
  specialty: string;
  description?: string | null;
  photoDataUrl?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}): Promise<OurDoctor> {
  await getPool();
  const withDescription = await hasDescriptionColumn();
  const req = request()
    .input("fullName", sql.NVarChar(150), input.fullName.trim())
    .input("specialty", sql.NVarChar(120), input.specialty.trim())
    .input("photoDataUrl", sql.NVarChar(sql.MAX), input.photoDataUrl ?? null)
    .input("isActive", sql.Bit, input.isActive === false ? 0 : 1)
    .input("sortOrder", sql.Int, input.sortOrder ?? 0);
  if (withDescription) {
    req.input("description", sql.NVarChar(2000), input.description?.trim() || null);
  }
  const result = await req.query(`
    INSERT INTO dbo.hospital_doctors (
      full_name, specialty${withDescription ? ", description" : ""}, photo_data_url, is_active, sort_order
    )
    OUTPUT ${outputColumnsFor(withDescription)}
    VALUES (
      @fullName, @specialty${withDescription ? ", @description" : ""}, @photoDataUrl, @isActive, @sortOrder
    )
  `);
  return mapDoctor(result.recordset[0] as Record<string, unknown>);
}

export async function updateDoctor(
  id: number,
  patch: {
    fullName?: string;
    specialty?: string;
    description?: string | null;
    photoDataUrl?: string | null;
    isActive?: boolean;
    sortOrder?: number;
  },
): Promise<OurDoctor | undefined> {
  const existing = await findDoctorById(id);
  if (!existing) return undefined;
  await getPool();
  const withDescription = await hasDescriptionColumn();
  const req = request()
    .input("id", sql.Int, id)
    .input("fullName", sql.NVarChar(150), patch.fullName !== undefined ? patch.fullName.trim() : existing.fullName)
    .input("specialty", sql.NVarChar(120), patch.specialty !== undefined ? patch.specialty.trim() : existing.specialty)
    .input(
      "photoDataUrl",
      sql.NVarChar(sql.MAX),
      patch.photoDataUrl !== undefined ? patch.photoDataUrl : existing.photoDataUrl,
    )
    .input(
      "isActive",
      sql.Bit,
      patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : existing.isActive ? 1 : 0,
    )
    .input("sortOrder", sql.Int, patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder);
  if (withDescription) {
    req.input(
      "description",
      sql.NVarChar(2000),
      (patch.description !== undefined ? patch.description : existing.description)?.trim() || null,
    );
  }
  const result = await req.query(`
    UPDATE dbo.hospital_doctors
    SET full_name = @fullName,
        specialty = @specialty,
        ${withDescription ? "description = @description," : ""}
        photo_data_url = @photoDataUrl,
        is_active = @isActive,
        sort_order = @sortOrder,
        updated_at = SYSDATETIMEOFFSET()
    OUTPUT ${outputColumnsFor(withDescription)}
    WHERE id = @id
  `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapDoctor(row) : undefined;
}

export async function deleteDoctor(id: number): Promise<boolean> {
  if (!(await tableExists())) return false;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`DELETE FROM dbo.hospital_doctors WHERE id = @id`);
  return (result.rowsAffected[0] ?? 0) > 0;
}
