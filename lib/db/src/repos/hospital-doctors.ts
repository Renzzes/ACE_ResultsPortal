/**
 * Curated "Our Doctors" directory for the Patient Portal: profile and specialty only.
 * Distinct from his-doctors.ts (LiveDB_ACE lookup) and scheduler-doctors.ts (ShanScheduler).
 * The dbo.hospital_doctors table is created by migration 034, never at runtime.
 */
import { getPool, request, sql } from "../pool";

export type OurDoctor = {
  id: number;
  fullName: string;
  specialty: string;
  photoDataUrl: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

const COLUMNS = `
  id, full_name, specialty, photo_data_url, is_active, sort_order, created_at, updated_at
`;

const OUTPUT_COLUMNS = `
  INSERTED.id, INSERTED.full_name, INSERTED.specialty, INSERTED.photo_data_url,
  INSERTED.is_active, INSERTED.sort_order, INSERTED.created_at, INSERTED.updated_at
`;

function mapDoctor(row: Record<string, unknown>): OurDoctor {
  return {
    id: Number(row.id),
    fullName: String(row.full_name ?? ""),
    specialty: String(row.specialty ?? ""),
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

export async function listDoctors(opts?: { activeOnly?: boolean }): Promise<OurDoctor[]> {
  if (!(await tableExists())) return [];
  await getPool();
  const activeOnly = Boolean(opts?.activeOnly);
  const result = await request().query(`
    SELECT ${COLUMNS}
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
    .query(`SELECT ${COLUMNS} FROM dbo.hospital_doctors WHERE id = @id`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapDoctor(row) : undefined;
}

export async function insertDoctor(input: {
  fullName: string;
  specialty: string;
  photoDataUrl?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}): Promise<OurDoctor> {
  await getPool();
  const result = await request()
    .input("fullName", sql.NVarChar(150), input.fullName.trim())
    .input("specialty", sql.NVarChar(120), input.specialty.trim())
    .input("photoDataUrl", sql.NVarChar(sql.MAX), input.photoDataUrl ?? null)
    .input("isActive", sql.Bit, input.isActive === false ? 0 : 1)
    .input("sortOrder", sql.Int, input.sortOrder ?? 0)
    .query(`
      INSERT INTO dbo.hospital_doctors (full_name, specialty, photo_data_url, is_active, sort_order)
      OUTPUT ${OUTPUT_COLUMNS}
      VALUES (@fullName, @specialty, @photoDataUrl, @isActive, @sortOrder)
    `);
  return mapDoctor(result.recordset[0] as Record<string, unknown>);
}

export async function updateDoctor(
  id: number,
  patch: {
    fullName?: string;
    specialty?: string;
    photoDataUrl?: string | null;
    isActive?: boolean;
    sortOrder?: number;
  },
): Promise<OurDoctor | undefined> {
  const existing = await findDoctorById(id);
  if (!existing) return undefined;
  await getPool();
  const result = await request()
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
    .input("sortOrder", sql.Int, patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder)
    .query(`
      UPDATE dbo.hospital_doctors
      SET full_name = @fullName,
          specialty = @specialty,
          photo_data_url = @photoDataUrl,
          is_active = @isActive,
          sort_order = @sortOrder,
          updated_at = SYSDATETIMEOFFSET()
      OUTPUT ${OUTPUT_COLUMNS}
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
