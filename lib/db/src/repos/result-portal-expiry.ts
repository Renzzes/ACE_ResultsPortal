import { getPool, request, sql } from "../pool";
import { asDate, bindInInts } from "../sql-helpers";

export type ResultPortalExpiry = {
  resultId: number;
  durationDays: number | null;
  expiresAt: Date | null;
};

const CHUNK = 500;

function chunks(ids: number[]): number[][] {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const out: number[][] = [];
  for (let i = 0; i < unique.length; i += CHUNK) out.push(unique.slice(i, i + CHUNK));
  return out;
}

/** True when 022_result_portal_expiry.sql has been applied. */
export async function schemaReady(): Promise<boolean> {
  try {
    await getPool();
    const result = await request().query(`
      SELECT OBJECT_ID(N'dbo.result_portal_expiry', N'U') AS expiry_oid
    `);
    const row = result.recordset[0] as { expiry_oid?: number | null } | undefined;
    return Boolean(row?.expiry_oid);
  } catch {
    return false;
  }
}

export async function listForResults(resultIds: number[]): Promise<Map<number, ResultPortalExpiry>> {
  const map = new Map<number, ResultPortalExpiry>();
  if (resultIds.length === 0) return map;
  await getPool();
  for (const ids of chunks(resultIds)) {
    const req = request();
    const result = await req.query(`
      SELECT result_id, duration_days, expires_at
      FROM dbo.result_portal_expiry
      WHERE result_id IN (${bindInInts(req, "rid", ids)})
    `);
    for (const row of result.recordset as Record<string, unknown>[]) {
      const resultId = Number(row.result_id);
      map.set(resultId, {
        resultId,
        durationDays: row.duration_days == null ? null : Number(row.duration_days),
        expiresAt: asDate(row.expires_at),
      });
    }
  }
  return map;
}

export type ExpiryRule = { durationDays: number | null; expiresAt: Date | null };

/** Sets (or clears, when both are null) the rule for the given results. Returns rows affected. */
export async function setForResults(resultIds: number[], rule: ExpiryRule, setByUserId: number): Promise<number> {
  await getPool();
  let affected = 0;
  for (const ids of chunks(resultIds)) {
    const req = request();
    const inList = bindInInts(req, "rid", ids);
    if (rule.durationDays == null && rule.expiresAt == null) {
      const result = await req.query(`DELETE FROM dbo.result_portal_expiry WHERE result_id IN (${inList})`);
      affected += result.rowsAffected[0] ?? 0;
      continue;
    }
    req.input("days", sql.Int, rule.durationDays);
    req.input("expiresAt", sql.DateTimeOffset, rule.expiresAt);
    req.input("setBy", sql.Int, setByUserId);
    const result = await req.query(`
      MERGE dbo.result_portal_expiry AS target
      USING (SELECT r.id AS result_id FROM dbo.results r WHERE r.id IN (${inList})) AS source
        ON target.result_id = source.result_id
      WHEN MATCHED THEN
        UPDATE SET duration_days = @days, expires_at = @expiresAt, set_by_user_id = @setBy, set_at = SYSDATETIMEOFFSET()
      WHEN NOT MATCHED THEN
        INSERT (result_id, duration_days, expires_at, set_by_user_id)
        VALUES (source.result_id, @days, @expiresAt, @setBy);
    `);
    affected += result.rowsAffected.reduce((sum, n) => sum + n, 0);
  }
  return affected;
}

/** Same as setForResults, for every result in the system. */
export async function setForAllResults(rule: ExpiryRule, setByUserId: number): Promise<number> {
  await getPool();
  const req = request();
  if (rule.durationDays == null && rule.expiresAt == null) {
    const result = await req.query(`DELETE FROM dbo.result_portal_expiry`);
    return result.rowsAffected[0] ?? 0;
  }
  req.input("days", sql.Int, rule.durationDays);
  req.input("expiresAt", sql.DateTimeOffset, rule.expiresAt);
  req.input("setBy", sql.Int, setByUserId);
  const result = await req.query(`
    MERGE dbo.result_portal_expiry AS target
    USING (SELECT r.id AS result_id FROM dbo.results r) AS source
      ON target.result_id = source.result_id
    WHEN MATCHED THEN
      UPDATE SET duration_days = @days, expires_at = @expiresAt, set_by_user_id = @setBy, set_at = SYSDATETIMEOFFSET()
    WHEN NOT MATCHED THEN
      INSERT (result_id, duration_days, expires_at, set_by_user_id)
      VALUES (source.result_id, @days, @expiresAt, @setBy);
  `);
  return result.rowsAffected.reduce((sum, n) => sum + n, 0);
}
