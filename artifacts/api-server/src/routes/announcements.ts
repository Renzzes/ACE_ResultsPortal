import { Router } from "express";
import {
  announcementsRepo,
  notificationsRepo,
  withTransaction,
  type AnnouncementTargetType,
  type NotificationPriority,
} from "@workspace/db";
import { requireAuth } from "../middlewares/auth";
import { denyAccess, logAudit } from "../lib/audit";
import { canManageAnnouncements } from "../lib/messaging-rbac";

const router = Router();
const SCHEMA_MSG =
  "Announcements schema is not installed. Run docs/migration/sql/007_create_notifications_messaging.sql against ACE_ResultsPortal.";
const TARGET_SCHEMA_MSG =
  "This database cannot store that announcement audience. Run docs/migration/sql/009_announcement_target_patients.sql against ACE_ResultsPortal.";

/** Audiences the CHECK constraint would reject, so the admin gets a fix-it message instead of a SQL error. */
async function unsupportedTargetTypes(
  targets: Array<{ targetType: AnnouncementTargetType }>,
): Promise<string[]> {
  const allowed = await announcementsRepo.listAnnouncementTargetTypes();
  if (!allowed) return [];
  return targets.map((t) => t.targetType).filter((t) => !allowed.includes(t));
}

type ParsedTarget = { targetType: AnnouncementTargetType; targetValue: string | null };

type AnnouncementInput = {
  title: string;
  body: string;
  priority: NotificationPriority;
  expiresAt: Date | null;
  targets: ParsedTarget[];
};

const TARGET_TYPES: AnnouncementTargetType[] = [
  "all_staff",
  "all_physicians",
  "department",
  "all_patients",
];

function parseTargets(raw: unknown): { targets?: ParsedTarget[]; error?: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "At least one target is required" };
  const targets: ParsedTarget[] = [];
  for (const entry of raw as Array<{ targetType?: unknown; targetValue?: unknown }>) {
    const targetType = String(entry.targetType ?? "") as AnnouncementTargetType;
    if (!TARGET_TYPES.includes(targetType)) return { error: "Invalid target type" };
    const targetValue = entry.targetValue == null ? null : String(entry.targetValue).trim();
    if (targetType === "department" && !targetValue) {
      return { error: "department target requires targetValue" };
    }
    targets.push({ targetType, targetValue });
  }
  return { targets };
}

/**
 * Create and Reuse share one validator, so a reused announcement is held to the
 * same rules as a new one instead of slipping through with a stale payload.
 */
function parseAnnouncementInput(
  raw: unknown,
): { input?: AnnouncementInput; error?: string } {
  const source = (raw ?? {}) as Record<string, unknown>;
  const title = String(source.title ?? "").trim();
  const body = String(source.body ?? "").trim();
  const priority = (String(source.priority ?? "normal") as NotificationPriority) || "normal";
  if (!title || title.length > 255 || !body) return { error: "title and body are required" };
  if (!["normal", "important", "urgent"].includes(priority)) return { error: "Invalid priority" };
  const parsed = parseTargets(source.targets);
  if (!parsed.targets) return { error: parsed.error ?? "At least one target is required" };
  const expiresAt = source.expiresAt ? new Date(String(source.expiresAt)) : null;
  return {
    input: {
      title,
      body,
      priority,
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
      targets: parsed.targets,
    },
  };
}

function formatAnnouncement(
  a: Awaited<ReturnType<typeof announcementsRepo.findAnnouncementById>>,
  targets: Awaited<ReturnType<typeof announcementsRepo.listTargets>> = [],
) {
  if (!a) return null;
  return {
    id: a.id,
    title: a.title,
    body: a.body,
    priority: a.priority,
    createdById: a.createdById,
    isPublished: a.isPublished,
    publishedAt: a.publishedAt ? a.publishedAt.toISOString() : null,
    expiresAt: a.expiresAt ? a.expiresAt.toISOString() : null,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    targets: targets.map((t) => ({
      targetType: t.targetType,
      targetValue: t.targetValue,
    })),
  };
}

async function resolveAudienceUserIds(
  targets: Array<{ targetType: AnnouncementTargetType; targetValue?: string | null }>,
): Promise<number[]> {
  const ids = new Set<number>();
  for (const t of targets) {
    if (t.targetType === "all_staff") {
      for (const id of await notificationsRepo.listActiveStaffUserIds()) ids.add(id);
      for (const id of await notificationsRepo.listActiveAdminUserIds()) ids.add(id);
    } else if (t.targetType === "all_physicians") {
      for (const id of await notificationsRepo.listActivePhysicianUserIds()) ids.add(id);
    } else if (t.targetType === "all_patients") {
      for (const id of await notificationsRepo.listActivePortalPatientUserIds()) ids.add(id);
    } else if (t.targetType === "department" && t.targetValue) {
      for (const id of await notificationsRepo.listActiveDepartmentUserIds(t.targetValue)) ids.add(id);
    }
  }
  return [...ids];
}

router.get("/announcements", requireAuth, async (req, res): Promise<void> => {
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: SCHEMA_MSG });
    return;
  }
  const includeDrafts = canManageAnnouncements(req.user!.role) && String(req.query.includeDrafts ?? "") === "1";
  const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
  const result = await announcementsRepo.listAnnouncements({ includeDrafts, page, limit });
  const data = await Promise.all(
    result.data.map(async (a) => formatAnnouncement(a, await announcementsRepo.listTargets(a.id))),
  );
  res.json({ data, total: result.total, page, limit });
});

/**
 * The signed-in user's own announcements that they have not closed yet, newest
 * first. An empty list is a normal answer, including on a database without the
 * messaging schema, because this feeds a background prompt.
 */
router.get("/announcements/pending", requireAuth, async (req, res): Promise<void> => {
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.json({ announcements: [] });
    return;
  }
  res.json({
    announcements: await announcementsRepo.listPendingAnnouncements(req.user!.userId),
  });
});

router.post("/announcements", requireAuth, async (req, res): Promise<void> => {
  if (!canManageAnnouncements(req.user!.role)) {
    await denyAccess(req, res, {
      error: "Forbidden",
      details: "Unauthorized attempt to create announcement",
    });
    return;
  }
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: SCHEMA_MSG });
    return;
  }

  const parsed = parseAnnouncementInput(req.body);
  if (!parsed.input) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const { title, body, priority, expiresAt, targets } = parsed.input;

  const unsupported = await unsupportedTargetTypes(targets);
  if (unsupported.length > 0) {
    res.status(503).json({ error: TARGET_SCHEMA_MSG, unsupportedTargetTypes: unsupported });
    return;
  }

  const created = await withTransaction(async (tx) => {
    const row = await announcementsRepo.insertAnnouncement(
      {
        title,
        body,
        priority,
        createdById: req.user!.userId,
        expiresAt,
      },
      tx,
    );
    await announcementsRepo.replaceTargets(row.id, targets, tx);
    await logAudit(
      {
        action: "edit",
        req,
        userId: req.user!.userId,
        userName: req.user!.username,
        details: `announcement_created id=${row.id}`,
      },
      tx,
    );
    return row;
  });

  res.status(201).json(formatAnnouncement(created, await announcementsRepo.listTargets(created.id)));
});

router.patch("/announcements/:id", requireAuth, async (req, res): Promise<void> => {
  if (!canManageAnnouncements(req.user!.role)) {
    await denyAccess(req, res, {
      error: "Forbidden",
      details: "Unauthorized attempt to edit announcement",
    });
    return;
  }
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: SCHEMA_MSG });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const existing = await announcementsRepo.findAnnouncementById(id);
  if (!existing) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  if (existing.isPublished) {
    res.status(400).json({ error: "Published announcements cannot be edited" });
    return;
  }

  const nextTargets = Array.isArray(req.body?.targets)
    ? (req.body.targets as Array<{ targetType: string; targetValue?: string }>).map((t) => ({
        targetType: t.targetType as AnnouncementTargetType,
        targetValue: t.targetValue ?? null,
      }))
    : null;
  if (nextTargets) {
    const unsupported = await unsupportedTargetTypes(nextTargets);
    if (unsupported.length > 0) {
      res.status(503).json({ error: TARGET_SCHEMA_MSG, unsupportedTargetTypes: unsupported });
      return;
    }
  }

  const updated = await announcementsRepo.updateAnnouncement(id, {
    title: req.body?.title != null ? String(req.body.title).trim() : undefined,
    body: req.body?.body != null ? String(req.body.body).trim() : undefined,
    priority: req.body?.priority,
    expiresAt: req.body?.expiresAt === null ? null : req.body?.expiresAt ? new Date(String(req.body.expiresAt)) : undefined,
  });
  if (nextTargets) {
    await announcementsRepo.replaceTargets(id, nextTargets);
  }
  res.json(formatAnnouncement(updated, await announcementsRepo.listTargets(id)));
});

/**
 * Reuse from the history list. The same row is updated and its notifications are
 * withdrawn and re-issued, so the audience gets one announcement — the revised one
 * — instead of the old copy plus a duplicate.
 */
router.post("/announcements/:id/revise", requireAuth, async (req, res): Promise<void> => {
  if (!canManageAnnouncements(req.user!.role)) {
    await denyAccess(req, res, {
      error: "Forbidden",
      details: "Unauthorized attempt to revise announcement",
    });
    return;
  }
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: SCHEMA_MSG });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const existing = await announcementsRepo.findAnnouncementById(id);
  if (!existing) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  const parsed = parseAnnouncementInput(req.body);
  if (!parsed.input) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const { title, body, priority, expiresAt, targets } = parsed.input;

  const unsupported = await unsupportedTargetTypes(targets);
  if (unsupported.length > 0) {
    res.status(503).json({ error: TARGET_SCHEMA_MSG, unsupportedTargetTypes: unsupported });
    return;
  }

  const revised = await withTransaction(async (tx) => {
    const row = await announcementsRepo.reviseAnnouncement(id, { title, body, priority, expiresAt }, tx);
    if (!row) return null;
    await announcementsRepo.replaceTargets(id, targets, tx);
    await notificationsRepo.deleteByEntity("announcement", "announcement", id, tx);
    let audience = 0;
    if (row.isPublished) {
      const recipientIds = await resolveAudienceUserIds(targets);
      audience = recipientIds.length;
      await notificationsRepo.insertNotificationsDeduped(
        recipientIds,
        {
          type: "announcement",
          title: row.title.slice(0, 255),
          body: "A new announcement has been published.",
          entityType: "announcement",
          entityId: row.id,
          priority: row.priority,
          expiresAt: row.expiresAt,
        },
        tx,
      );
    }
    await logAudit(
      {
        action: "edit",
        req,
        userId: req.user!.userId,
        userName: req.user!.username,
        details: `announcement_revised id=${row.id} audience=${audience}`,
      },
      tx,
    );
    return row;
  });

  if (!revised) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  res.json(formatAnnouncement(revised, await announcementsRepo.listTargets(id)));
});

/** Withdraw an announcement completely: its bell entries go with it. */
router.delete("/announcements/:id", requireAuth, async (req, res): Promise<void> => {
  if (!canManageAnnouncements(req.user!.role)) {
    await denyAccess(req, res, {
      error: "Forbidden",
      details: "Unauthorized attempt to delete announcement",
    });
    return;
  }
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: SCHEMA_MSG });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const existing = await announcementsRepo.findAnnouncementById(id);
  if (!existing) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }

  const result = await withTransaction(async (tx) => {
    const withdrawn = await notificationsRepo.deleteByEntity("announcement", "announcement", id, tx);
    const deleted = await announcementsRepo.deleteAnnouncement(id, tx);
    if (!deleted) return null;
    await logAudit(
      {
        action: "delete",
        req,
        userId: req.user!.userId,
        userName: req.user!.username,
        details: `announcement_deleted id=${id} withdrawn=${withdrawn}`,
      },
      tx,
    );
    return withdrawn;
  });

  if (result === null) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  res.json({ id, withdrawnNotifications: result });
});

router.post("/announcements/:id/publish", requireAuth, async (req, res): Promise<void> => {
  if (!canManageAnnouncements(req.user!.role)) {
    await denyAccess(req, res, {
      error: "Forbidden",
      details: "Unauthorized attempt to publish announcement",
    });
    return;
  }
  if (!(await notificationsRepo.messagingSchemaReady())) {
    res.status(503).json({ error: SCHEMA_MSG });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const existing = await announcementsRepo.findAnnouncementById(id);
  if (!existing) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  if (existing.isPublished) {
    res.status(400).json({ error: "Already published" });
    return;
  }
  if (existing.expiresAt && existing.expiresAt.getTime() < Date.now()) {
    res.status(400).json({ error: "Announcement has expired" });
    return;
  }

  const targets = await announcementsRepo.listTargets(id);
  if (targets.length === 0) {
    res.status(400).json({ error: "Announcement has no targets" });
    return;
  }

  const published = await withTransaction(async (tx) => {
    const row = await announcementsRepo.publishAnnouncement(id, tx);
    if (!row) return null;
    const recipientIds = await resolveAudienceUserIds(
      targets.map((t) => ({ targetType: t.targetType, targetValue: t.targetValue })),
    );
    await notificationsRepo.insertNotificationsDeduped(
      recipientIds,
      {
        type: "announcement",
        title: row.title.slice(0, 255),
        body: "A new announcement has been published.",
        entityType: "announcement",
        entityId: row.id,
        priority: row.priority,
        expiresAt: row.expiresAt,
      },
      tx,
    );
    await logAudit(
      {
        action: "edit",
        req,
        userId: req.user!.userId,
        userName: req.user!.username,
        details: `announcement_published id=${row.id} recipients=${recipientIds.length}`,
      },
      tx,
    );
    return row;
  });

  if (!published) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  res.json(formatAnnouncement(published, targets));
});

export default router;
