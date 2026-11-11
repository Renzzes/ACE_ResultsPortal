import { getPool, request, sql } from "../pool";

/**
 * dbo.portal_settings (migration 033): hospital-wide patient-portal switches that
 * administrators change under Roles & Permissions. A missing row (or a missing table) means
 * the default, so nothing changes until an administrator flips a switch.
 */
export const PORTAL_SETTING_DEFAULTS = {
  patient_messages_enabled: true,
} as const;

export type PortalSettingKey = keyof typeof PORTAL_SETTING_DEFAULTS;

let tablePresent: boolean | null = null;

export async function schemaReady(): Promise<boolean> {
  if (tablePresent) return true;
  try {
    await getPool();
    const result = await request().query(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.portal_settings', N'U') IS NULL THEN 0 ELSE 1 END AS present`,
    );
    tablePresent = Number((result.recordset[0] as { present: number } | undefined)?.present ?? 0) === 1;
  } catch {
    tablePresent = false;
  }
  return tablePresent;
}

export async function getSetting(key: PortalSettingKey): Promise<boolean> {
  if (!(await schemaReady())) return PORTAL_SETTING_DEFAULTS[key];
  const result = await request()
    .input("key", sql.NVarChar(64), key)
    .query(`SELECT enabled FROM dbo.portal_settings WHERE setting_key = @key`);
  const row = result.recordset[0] as { enabled: boolean } | undefined;
  return row ? Boolean(row.enabled) : PORTAL_SETTING_DEFAULTS[key];
}

export async function setSetting(
  key: PortalSettingKey,
  enabled: boolean,
  updatedBy: { id: number; name: string },
): Promise<void> {
  await getPool();
  await request()
    .input("key", sql.NVarChar(64), key)
    .input("enabled", sql.Bit, enabled)
    .input("updatedById", sql.Int, updatedBy.id)
    .input("updatedByName", sql.NVarChar(200), updatedBy.name)
    .query(
      `MERGE dbo.portal_settings AS target
       USING (SELECT @key AS setting_key) AS source
       ON target.setting_key = source.setting_key
       WHEN MATCHED THEN
         UPDATE SET enabled = @enabled, updated_by_id = @updatedById, updated_by_name = @updatedByName,
                    updated_at = SYSDATETIMEOFFSET()
       WHEN NOT MATCHED THEN
         INSERT (setting_key, enabled, updated_by_id, updated_by_name)
         VALUES (@key, @enabled, @updatedById, @updatedByName);`,
    );
}
