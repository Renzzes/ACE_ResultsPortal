import { getPool, request, sql } from "../pool";
import { asRequiredDate, bindInInts } from "../sql-helpers";

/** Per-result lifetime of the document access code (set in Admin > Results Management). */
export type ResultAccessCodeExpiryRule = {
  resultId: number;
  durationDays: number;
  /** When the rule was set; codes issued earlier get their window counted from here. */
  setAt: Date;
};

const CHUNK = 500;

function chunks(ids: number[]): number[][] {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const out: number[][] = [];
  for (let i = 0; i < unique.length; i += CHUNK) out.push(unique.slice(i, i + CHUNK));
  return out;
}

/** True when 022_result_access_code_expiry.sql has been applied. */
export async function schemaReady(): Promise<boolean> {
  try {
    await getPool();
    const result = await request().query(`
      SELECT
        OBJECT_ID(N'dbo.result_access_code_expiry', N'U') AS expiry_oid,
        OBJECT_ID(N'dbo.result_access_code_expiry_default', N'U') AS default_oid
    `);
    const row = result.recordset[0] as { expiry_oid?: number | null; default_oid?: number | null } | undefined;
    return Boolean(row?.expiry_oid && row?.default_oid);
  } catch {
    return false;
  }
}

export async function listForResults(resultIds: number[]): Promise<Map<number, ResultAccessCodeExpiryRule>> {
  const map = new Map<number, ResultAccessCodeExpiryRule>();
  if (resultIds.length === 0) return map;
  await getPool();
  for (const ids of chunks(resultIds)) {
    const req = request();
    const result = await req.query(`
      SELECT result_id, duration_days, set_at
      FROM dbo.result_access_code_expiry
      WHERE result_id IN (${bindInInts(req, "rid", ids)})
    `);
    for (const row of result.recordset as Record<string, unknown>[]) {
      const resultId = Number(row.result_id);
      map.set(resultId, {
        resultId,
        durationDays: Number(row.duration_days),
        setAt: asRequiredDate(row.set_at),
      });
    }
  }
  return map;
}

/** Sets the lifetime (restarting the window now) or removes it when durationDays is null. */
export async function setForResults(
  resultIds: number[],
  durationDays: number | null,
  setByUserId: number,
): Promise<number> {
  await getPool();
  let affected = 0;
  for (const ids of chunks(resultIds)) {
    const req = request();
    const inList = bindInInts(req, "rid", ids);
    if (durationDays == null) {
      const result = await req.query(`DELETE FROM dbo.result_access_code_expiry WHERE result_id IN (${inList})`);
      affected += result.rowsAffected[0] ?? 0;
      continue;
    }
    req.input("days", sql.Int, durationDays);
    req.input("setBy", sql.Int, setByUserId);
    const result = await req.query(`
      MERGE dbo.result_access_code_expiry AS target
      USING (SELECT r.id AS result_id FROM dbo.results r WHERE r.id IN (${inList})) AS source
        ON target.result_id = source.result_id
      WHEN MATCHED THEN
        UPDATE SET duration_days = @days, set_by_user_id = @setBy, set_at = SYSDATETIMEOFFSET()
      WHEN NOT MATCHED THEN
        INSERT (result_id, duration_days, set_by_user_id)
        VALUES (source.result_id, @days, @setBy);
    `);
    affected += result.rowsAffected.reduce((sum, n) => sum + n, 0);
  }
  return affected;
}

/** Lifetime applied to newly uploaded results; null = never expires. */
export async function getDefaultDays(): Promise<number | null> {
  await getPool();
  const result = await request().query(`
    SELECT duration_days FROM dbo.result_access_code_expiry_default WHERE id = 1
  `);
  const row = result.recordset[0] as { duration_days?: number | null } | undefined;
  return row?.duration_days == null ? null : Number(row.duration_days);
}

export async function setDefaultDays(durationDays: number | null, setByUserId: number): Promise<void> {
  await getPool();
  await request()
    .input("days", sql.Int, durationDays)
    .input("setBy", sql.Int, setByUserId)
    .query(`
      MERGE dbo.result_access_code_expiry_default AS target
      USING (SELECT 1 AS id) AS source ON target.id = source.id
      WHEN MATCHED THEN
        UPDATE SET duration_days = @days, set_by_user_id = @setBy, set_at = SYSDATETIMEOFFSET()
      WHEN NOT MATCHED THEN
        INSERT (id, duration_days, set_by_user_id) VALUES (1, @days, @setBy);
    `);
}

/** Same as setForResults, for every result in the system. */
export async function setForAllResults(durationDays: number | null, setByUserId: number): Promise<number> {
  await getPool();
  const req = request();
  if (durationDays == null) {
    const result = await req.query(`DELETE FROM dbo.result_access_code_expiry`);
    return result.rowsAffected[0] ?? 0;
  }
  req.input("days", sql.Int, durationDays);
  req.input("setBy", sql.Int, setByUserId);
  const result = await req.query(`
    MERGE dbo.result_access_code_expiry AS target
    USING (SELECT r.id AS result_id FROM dbo.results r) AS source
      ON target.result_id = source.result_id
    WHEN MATCHED THEN
      UPDATE SET duration_days = @days, set_by_user_id = @setBy, set_at = SYSDATETIMEOFFSET()
    WHEN NOT MATCHED THEN
      INSERT (result_id, duration_days, set_by_user_id)
      VALUES (source.result_id, @days, @setBy);
  `);
  return result.rowsAffected.reduce((sum, n) => sum + n, 0);
}
