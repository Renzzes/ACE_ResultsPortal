import type { Transaction } from "mssql";
import type {
  AnnouncementRow,
  AnnouncementTargetRow,
  AnnouncementTargetType,
  NotificationPriority,
} from "../types";
import { mapAnnouncement, mapAnnouncementTarget } from "../mappers";
import { getPool, request, sql } from "../pool";

export async function insertAnnouncement(
  input: {
    title: string;
    body: string;
    priority: NotificationPriority;
    createdById: number;
    expiresAt?: Date | null;
  },
  tx?: Transaction,
): Promise<AnnouncementRow> {
  if (!tx) await getPool();
  const result = await request(tx)
    .input("title", sql.NVarChar(255), input.title)
    .input("body", sql.NVarChar(sql.MAX), input.body)
    .input("priority", sql.NVarChar(32), input.priority)
    .input("createdById", sql.Int, input.createdById)
    .input("expiresAt", sql.DateTimeOffset, input.expiresAt ?? null)
    .query(`
      INSERT INTO dbo.announcements (title, body, priority, created_by_id, expires_at)
      OUTPUT INSERTED.*
      VALUES (@title, @body, @priority, @createdById, @expiresAt)
    `);
  return mapAnnouncement(result.recordset[0] as Record<string, unknown>);
}

export async function replaceTargets(
  announcementId: number,
  targets: Array<{ targetType: AnnouncementTargetType; targetValue?: string | null }>,
  tx?: Transaction,
): Promise<void> {
  if (!tx) await getPool();
  await request(tx)
    .input("announcementId", sql.Int, announcementId)
    .query(`DELETE FROM dbo.announcement_targets WHERE announcement_id = @announcementId`);
  for (const t of targets) {
    await request(tx)
      .input("announcementId", sql.Int, announcementId)
      .input("targetType", sql.NVarChar(32), t.targetType)
      .input("targetValue", sql.NVarChar(64), t.targetValue ?? null)
      .query(`
        INSERT INTO dbo.announcement_targets (announcement_id, target_type, target_value)
        VALUES (@announcementId, @targetType, @targetValue)
      `);
  }
}

/** SQL Server stores a CHECK body as quoted literals, e.g. ([c]='a' OR [c]='b'). */
export function parseAllowedTargetTypes(definition: string): string[] {
  return [...definition.matchAll(/'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
}

/**
 * Read-only: the target types CK_announcement_targets_type accepts. Migration
 * 007 created that constraint without N'all_patients' and 009 widens it, so a
 * database still on 007 rejects a patient audience deep inside SQL Server.
 * null means the constraint could not be read, which must never block a save.
 */
export async function listAnnouncementTargetTypes(): Promise<string[] | null> {
  try {
    await getPool();
    const result = await request().query(`
      SELECT definition
      FROM sys.check_constraints
      WHERE name = N'CK_announcement_targets_type'
        AND parent_object_id = OBJECT_ID(N'dbo.announcement_targets')
    `);
    const definition = String(
      (result.recordset[0] as { definition?: string } | undefined)?.definition ?? "",
    );
    if (!definition) return null;
    return parseAllowedTargetTypes(definition);
  } catch {
    return null;
  }
}

export type PendingAnnouncement = {
  announcementId: number;
  /** The unread notification that carries it; marking it read is the dismissal. */
  notificationId: number;
  title: string;
  body: string;
  priority: NotificationPriority;
  publishedAt: string | null;
  expiresAt: string | null;
};

/**
 * Announcements this recipient was addressed in and has not closed yet.
 * Membership comes from the publish-time fan-out in dbo.notifications, so the
 * audience rules are never re-implemented here and a user can only ever see
 * their own rows.
 */
export async function listPendingAnnouncements(
  recipientUserId: number,
): Promise<PendingAnnouncement[]> {
  await getPool();
  const result = await request()
    .input("recipientUserId", sql.Int, recipientUserId)
    .query(`
      SELECT TOP (10)
        n.id AS notificationId,
        a.id AS announcementId,
        a.title AS title,
        a.body AS body,
        a.priority AS priority,
        CONVERT(varchar(30), a.published_at, 127) AS publishedAt,
        CONVERT(varchar(30), a.expires_at, 127) AS expiresAt
      FROM dbo.notifications n
      INNER JOIN dbo.announcements a ON a.id = n.entity_id
      WHERE n.recipient_user_id = @recipientUserId
        AND n.type = N'announcement'
        AND n.entity_type = N'announcement'
        AND n.is_read = 0
        AND a.is_published = 1
        AND (a.expires_at IS NULL OR a.expires_at > SYSDATETIMEOFFSET())
      ORDER BY COALESCE(a.published_at, a.created_at) DESC, n.id DESC
    `);
  return (result.recordset as Record<string, unknown>[]).map((row) => ({
    announcementId: Number(row.announcementId),
    notificationId: Number(row.notificationId),
    title: String(row.title ?? ""),
    body: String(row.body ?? ""),
    priority: String(row.priority ?? "normal") as NotificationPriority,
    publishedAt: row.publishedAt == null ? null : String(row.publishedAt),
    expiresAt: row.expiresAt == null ? null : String(row.expiresAt),
  }));
}

export async function findAnnouncementById(id: number): Promise<AnnouncementRow | undefined> {
  await getPool();
  const result = await request()
    .input("id", sql.Int, id)
    .query(`SELECT * FROM dbo.announcements WHERE id = @id`);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapAnnouncement(row) : undefined;
}

export async function listTargets(announcementId: number): Promise<AnnouncementTargetRow[]> {
  await getPool();
  const result = await request()
    .input("announcementId", sql.Int, announcementId)
    .query(`SELECT * FROM dbo.announcement_targets WHERE announcement_id = @announcementId`);
  return (result.recordset as Record<string, unknown>[]).map(mapAnnouncementTarget);
}

export async function listAnnouncements(opts: {
  includeDrafts?: boolean;
  page?: number;
  limit?: number;
}): Promise<{ data: AnnouncementRow[]; total: number }> {
  await getPool();
  const page = opts.page ?? 1;
  const limit = Math.min(opts.limit ?? 20, 50);
  const offset = (page - 1) * limit;
  const draftClause = opts.includeDrafts ? "" : "WHERE is_published = 1";
  const countResult = await request().query(`SELECT COUNT(*) AS total FROM dbo.announcements ${draftClause}`);
  const total = Number((countResult.recordset[0] as { total: number }).total ?? 0);
  const result = await request()
    .input("offset", sql.Int, offset)
    .input("limit", sql.Int, limit)
    .query(`
      SELECT * FROM dbo.announcements
      ${draftClause}
      ORDER BY COALESCE(published_at, created_at) DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return {
    data: (result.recordset as Record<string, unknown>[]).map(mapAnnouncement),
    total,
  };
}

export async function updateAnnouncement(
  id: number,
  patch: {
    title?: string;
    body?: string;
    priority?: NotificationPriority;
    expiresAt?: Date | null;
  },
  tx?: Transaction,
): Promise<AnnouncementRow | undefined> {
  if (!tx) await getPool();
  const existing = await findAnnouncementById(id);
  if (!existing) return undefined;
  if (existing.isPublished) return existing;

  const result = await request(tx)
    .input("id", sql.Int, id)
    .input("title", sql.NVarChar(255), patch.title ?? existing.title)
    .input("body", sql.NVarChar(sql.MAX), patch.body ?? existing.body)
    .input("priority", sql.NVarChar(32), patch.priority ?? existing.priority)
    .input(
      "expiresAt",
      sql.DateTimeOffset,
      patch.expiresAt === undefined ? existing.expiresAt : patch.expiresAt,
    )
    .query(`
      UPDATE dbo.announcements
      SET title = @title,
          body = @body,
          priority = @priority,
          expires_at = @expiresAt,
          updated_at = SYSDATETIMEOFFSET()
      OUTPUT INSERTED.*
      WHERE id = @id AND is_published = 0
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapAnnouncement(row) : undefined;
}

/**
 * Reuse edits the announcement it came from instead of inserting a second row,
 * so an updated notice replaces the old one rather than stacking up duplicates.
 * A published row keeps its published flag and gets a fresh published_at so the
 * revision sorts as the newest thing its audience has not closed yet.
 */
export async function reviseAnnouncement(
  id: number,
  patch: {
    title: string;
    body: string;
    priority: NotificationPriority;
    expiresAt?: Date | null;
  },
  tx?: Transaction,
): Promise<AnnouncementRow | undefined> {
  if (!tx) await getPool();
  const result = await request(tx)
    .input("id", sql.Int, id)
    .input("title", sql.NVarChar(255), patch.title)
    .input("body", sql.NVarChar(sql.MAX), patch.body)
    .input("priority", sql.NVarChar(32), patch.priority)
    .input(
      "expiresAt",
      sql.DateTimeOffset,
      patch.expiresAt === undefined ? null : patch.expiresAt,
    )
    .query(`
      UPDATE dbo.announcements
      SET title = @title,
          body = @body,
          priority = @priority,
          expires_at = @expiresAt,
          published_at = CASE WHEN is_published = 1 THEN SYSDATETIMEOFFSET() ELSE published_at END,
          updated_at = SYSDATETIMEOFFSET()
      OUTPUT INSERTED.*
      WHERE id = @id
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapAnnouncement(row) : undefined;
}

/** announcement_targets rows cascade with the announcement itself. */
export async function deleteAnnouncement(id: number, tx?: Transaction): Promise<boolean> {
  if (!tx) await getPool();
  const result = await request(tx)
    .input("id", sql.Int, id)
    .query(`DELETE FROM dbo.announcements OUTPUT DELETED.id WHERE id = @id`);
  return result.recordset.length > 0;
}

export async function publishAnnouncement(
  id: number,
  tx?: Transaction,
): Promise<AnnouncementRow | undefined> {
  if (!tx) await getPool();
  const result = await request(tx)
    .input("id", sql.Int, id)
    .query(`
      UPDATE dbo.announcements
      SET is_published = 1,
          published_at = SYSDATETIMEOFFSET(),
          updated_at = SYSDATETIMEOFFSET()
      OUTPUT INSERTED.*
      WHERE id = @id AND is_published = 0
    `);
  const row = result.recordset[0] as Record<string, unknown> | undefined;
  return row ? mapAnnouncement(row) : undefined;
}
