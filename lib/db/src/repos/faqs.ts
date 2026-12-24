/**
 * Admin-managed FAQ entries for the patient dashboard.
 * The table dbo.faqs is created by migration 037, never at runtime.
 * The answer is plain text on purpose: the portal shows it in a dialog with no rich-text rendering.
 */
import { getPool, request, sql } from "../pool";

export type Faq = {
  id: number;
  question: string;
  answer: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

const COLUMNS = `
  id, question, answer, is_active, sort_order, created_at, updated_at
`;

const OUTPUT_COLUMNS = `
  INSERTED.id, INSERTED.question, INSERTED.answer, INSERTED.is_active,
  INSERTED.sort_order, INSERTED.created_at, INSERTED.updated_at
`;

function mapFaq(row: Record<string, unknown>): Faq {
  return {
    id: Number(row.id),
    question: String(row.question ?? ""),
    answer: String(row.answer ?? ""),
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
      SELECT CASE WHEN OBJECT_ID(N'dbo.faqs', N'U') IS NULL THEN 0 ELSE 1 END AS present
    `);
    return Number((result.recordset[0] as { present: number }).present) === 1;
  } catch {
    return false;
  }
}

export async function listFaqs(opts?: { activeOnly?: boolean }): Promise<Faq[]> {
  if (!(await tableExists())) return [];
  await getPool();
  const activeOnly = Boolean(opts?.activeOnly);
  const result = await request().query(`
    SELECT ${COLUMNS}
    FROM dbo.faqs
    ${activeOnly ? "WHERE is_active = 1" : ""}
    ORDER BY sort_order ASC, id ASC
  `);
  return (result.recordset as Record<string, unknown>[]).map(mapFaq);
}

export async function findFaqById(id: number): Promise<Faq | undefined> {
  if (!(await tableExists())) return undefined;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`SELECT ${COLUMNS} FROM dbo.faqs WHERE id = @id`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapFaq(row) : undefined;
}

export async function insertFaq(input: {
  question: string;
  answer: string;
  isActive?: boolean;
  sortOrder?: number;
}): Promise<Faq> {
  await getPool();
  const result = await request()
    .input("question", sql.NVarChar(300), input.question.trim())
    .input("answer", sql.NVarChar(2000), input.answer.trim())
    .input("isActive", sql.Bit, input.isActive === false ? 0 : 1)
    .input("sortOrder", sql.Int, input.sortOrder ?? 0)
    .query(`
      INSERT INTO dbo.faqs (question, answer, is_active, sort_order)
      OUTPUT ${OUTPUT_COLUMNS}
      VALUES (@question, @answer, @isActive, @sortOrder)
    `);
  return mapFaq(result.recordset[0] as Record<string, unknown>);
}

export async function updateFaq(
  id: number,
  patch: { question?: string; answer?: string; isActive?: boolean; sortOrder?: number },
): Promise<Faq | undefined> {
  const existing = await findFaqById(id);
  if (!existing) return undefined;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .input(
      "question",
      sql.NVarChar(300),
      patch.question !== undefined ? patch.question.trim() : existing.question,
    )
    .input("answer", sql.NVarChar(2000), patch.answer !== undefined ? patch.answer.trim() : existing.answer)
    .input(
      "isActive",
      sql.Bit,
      patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : existing.isActive ? 1 : 0,
    )
    .input("sortOrder", sql.Int, patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder)
    .query(`
      UPDATE dbo.faqs
      SET question = @question,
          answer = @answer,
          is_active = @isActive,
          sort_order = @sortOrder,
          updated_at = SYSDATETIMEOFFSET()
      OUTPUT ${OUTPUT_COLUMNS}
      WHERE id = @id
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapFaq(row) : undefined;
}

export async function deleteFaq(id: number): Promise<boolean> {
  if (!(await tableExists())) return false;
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`DELETE FROM dbo.faqs WHERE id = @id`);
  return (result.rowsAffected[0] ?? 0) > 0;
}
