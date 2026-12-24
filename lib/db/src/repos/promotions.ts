/**
 * Admin-managed "Promotions and Updates" slides for the patient dashboard.
 * The table dbo.promotions is created by migration 036, never at runtime.
 * Distinct from announcements.ts: an announcement is targeted text with an audience and an expiry,
 * a promotion is an image the admin uploads and every patient sees in the carousel.
 */
import { getPool, request, sql } from "../pool";

export type Promotion = {
  id: number;
  title: string;
  imageDataUrl: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

const COLUMNS = `
  id, title, image_data_url, is_active, sort_order, created_at, updated_at
`;

function mapPromotion(row: Record<string, unknown>): Promotion {
  return {
    id: Number(row.id),
    title: String(row.title ?? ""),
    imageDataUrl: String(row.image_data_url ?? ""),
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
      SELECT CASE WHEN OBJECT_ID(N'dbo.promotions', N'U') IS NULL THEN 0 ELSE 1 END AS present
    `);
    return Number((result.recordset[0] as { present: number }).present) === 1;
  } catch {
    return false;
  }
}

export async function listPromotions(opts?: { activeOnly?: boolean }): Promise<Promotion[]> {
  if (!(await tableExists())) return [];
  await getPool();
  const activeOnly = Boolean(opts?.activeOnly);
  const result = await request().query(`
    SELECT ${COLUMNS}
    FROM dbo.promotions
    ${activeOnly ? "WHERE is_active = 1" : ""}
    ORDER BY sort_order ASC, id ASC
  `);
  return (result.recordset as Record<string, unknown>[]).map(mapPromotion);
}

export async function findPromotionById(id: number): Promise<Promotion | undefined> {
  if (!(await tableExists())) return undefined;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`SELECT ${COLUMNS} FROM dbo.promotions WHERE id = @id`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapPromotion(row) : undefined;
}

export async function insertPromotion(input: {
  title: string;
  imageDataUrl: string;
  isActive?: boolean;
  sortOrder?: number;
}): Promise<Promotion> {
  await getPool();
  const result = await request()
    .input("title", sql.NVarChar(150), input.title.trim())
    .input("imageDataUrl", sql.NVarChar(sql.MAX), input.imageDataUrl)
    .input("isActive", sql.Bit, input.isActive === false ? 0 : 1)
    .input("sortOrder", sql.Int, input.sortOrder ?? 0)
    .query(`
      INSERT INTO dbo.promotions (title, image_data_url, is_active, sort_order)
      OUTPUT INSERTED.id, INSERTED.title, INSERTED.image_data_url, INSERTED.is_active,
             INSERTED.sort_order, INSERTED.created_at, INSERTED.updated_at
      VALUES (@title, @imageDataUrl, @isActive, @sortOrder)
    `);
  return mapPromotion(result.recordset[0] as Record<string, unknown>);
}

export async function updatePromotion(
  id: number,
  patch: { title?: string; imageDataUrl?: string; isActive?: boolean; sortOrder?: number },
): Promise<Promotion | undefined> {
  const existing = await findPromotionById(id);
  if (!existing) return undefined;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .input("title", sql.NVarChar(150), patch.title !== undefined ? patch.title.trim() : existing.title)
    .input(
      "imageDataUrl",
      sql.NVarChar(sql.MAX),
      patch.imageDataUrl !== undefined ? patch.imageDataUrl : existing.imageDataUrl,
    )
    .input("isActive", sql.Bit, patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : existing.isActive ? 1 : 0)
    .input("sortOrder", sql.Int, patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder)
    .query(`
      UPDATE dbo.promotions
      SET title = @title,
          image_data_url = @imageDataUrl,
          is_active = @isActive,
          sort_order = @sortOrder,
          updated_at = SYSDATETIMEOFFSET()
      OUTPUT INSERTED.id, INSERTED.title, INSERTED.image_data_url, INSERTED.is_active,
             INSERTED.sort_order, INSERTED.created_at, INSERTED.updated_at
      WHERE id = @id
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapPromotion(row) : undefined;
}

export async function deletePromotion(id: number): Promise<boolean> {
  if (!(await tableExists())) return false;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`DELETE FROM dbo.promotions WHERE id = @id`);
  return (result.rowsAffected[0] ?? 0) > 0;
}
