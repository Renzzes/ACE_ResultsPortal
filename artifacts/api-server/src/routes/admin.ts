import { Router } from "express";
import {
  adminOverviewRepo,
  adminOpsRepo,
  portalSettingsRepo,
  rolePermissionsRepo,
  departmentsRepo,
  patientsRepo,
  resultsRepo,
  schedulerDoctorsRepo,
  hisDoctorsRepo,
  ourDoctorsRepo,
  promotionsRepo,
  faqsRepo,
  usersRepo,
  resultAccessCodeExpiryRepo,
  listRbacRoles,
  seedPermissionsForDepartment,
  type RolePermissionRow,
  type SchedulerDoctor,
  type HospitalDoctor,
  ROLE_PERMISSION_KEYS,
} from "@workspace/db";
import { ListPatientsQueryParams } from "@workspace/api-zod";
import { requireAuth, requireRole } from "../middlewares/auth";
import { logAudit, logAuditBestEffort } from "../lib/audit";
import { setPatientMessagesEnabled } from "../lib/portal-features";
import {
  queuePortalPromotionNotification,
  queuePortalPromotionNotificationWithdrawal,
} from "../lib/notify-promotion-published";
import { logger } from "../lib/logger";
import { formatPatient, formatFaq, formatOurDoctor, formatPromotion, physicianName } from "../lib/formatters";
import {
  ACCESS_CODE_EXPIRY_SCHEMA_MESSAGE,
  accessCodeExpiresAt,
  accessCodeExpirySchemaReady,
  isExpiredAt,
  parseAccessCodeExpiryRequest,
  parseDefaultExpiryRequest,
} from "../lib/result-access-code-expiry";

const router = Router();

function formatDepartment(row: Awaited<ReturnType<typeof departmentsRepo.listDepartments>>[number]) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
    resultScope: row.resultScope,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Admin Patient Accounts: only hospital patients linked to a real patient-role portal user.
 * Does not replace GET /api/patients (hospital directory for Staff Desk / history / uploads).
 */
router.get("/admin/patient-accounts", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const params = ListPatientsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const { search, page = 1, limit = 20 } = params.data;
  try {
    const result = await patientsRepo.listPortalAccountPatients({ search, page, limit });
    const patientIds = result.data.map((p) => p.id);
    const [counts, physiciansByPatient] = await Promise.all([
      resultsRepo.countResultsByPatientIds(patientIds),
      patientsRepo.listAssignedPhysiciansForPatients(patientIds),
    ]);
    res.json({
      data: result.data.map((p) => {
        const assigned = (physiciansByPatient.get(p.id) ?? []).map((r) => ({
          id: r.id,
          name: physicianName(r.lastName, r.firstName),
        }));
        return {
          ...formatPatient(p, counts[p.id] ?? 0, assigned),
          portalActive: p.portalUserActive,
        };
      }),
      total: result.total,
      page,
      limit,
    });
  } catch {
    res.status(500).json({ error: "Unable to load patient portal accounts." });
  }
});

/**
 * ShanScheduler doctor directory for the admin picker. Read-only: ShanScheduler
 * owns dbo.Doctors and nothing here can write to it. Pass ?q= to search by name
 * or ID, or ?id=DOC-3001 to resolve one stored link back to a name.
 */
router.get(
  "/admin/scheduler-doctors",
  requireAuth,
  requireRole("super_admin"),
  async (req, res): Promise<void> => {
    const exactId = typeof req.query.id === "string" ? req.query.id.trim() : "";
    const term = typeof req.query.q === "string" ? req.query.q : "";

    const failure = (
      reason: "invalid_query" | "unconfigured" | "unavailable",
    ): void => {
      if (reason === "invalid_query") {
        res.status(400).json({
          error: "Enter at least 2 characters to search ShanScheduler doctors.",
        });
        return;
      }
      res.json({
        status: reason,
        query: exactId || term.trim(),
        doctors: [],
        truncated: false,
        message:
          reason === "unconfigured"
            ? "ShanScheduler is not configured on this Portal, so doctor search is unavailable."
            : "ShanScheduler could not be reached. Save the account anyway and link it later.",
      });
    };

    try {
      let doctors: SchedulerDoctor[];
      let truncated = false;

      if (exactId) {
        const lookup = await schedulerDoctorsRepo.findSchedulerDoctorById(exactId);
        if (lookup.ok === false) {
          failure(lookup.reason);
          return;
        }
        doctors = lookup.doctor ? [lookup.doctor] : [];
      } else {
        const search = await schedulerDoctorsRepo.searchSchedulerDoctors(term);
        if (search.ok === false) {
          failure(search.reason);
          return;
        }
        doctors = search.rows;
        truncated = search.truncated;
      }

      const owners = await usersRepo.findSchedulerDoctorOwners(doctors.map((d) => d.id));
      res.json({
        status: "ok",
        query: exactId || term.trim(),
        doctors: doctors.map((d) => ({ ...d, linkedTo: owners.get(d.id) ?? null })),
        truncated,
      });
    } catch {
      res.status(500).json({ error: "Unable to search ShanScheduler doctors." });
    }
  },
);

/**
 * LiveDB_ACE physician directory for the admin picker. Read-only against
 * dbo.vwVouchersPayableMstrList with description = 'DOCTORS'; LiveDB_ACE is
 * never written and the Portal stores the chosen FK_psDatacenter in its own
 * database. Pass ?q= to search by hospital name, or ?id=9938 to resolve one
 * stored link back to a name.
 */
router.get(
  "/admin/his-doctors",
  requireAuth,
  requireRole("super_admin"),
  async (req, res): Promise<void> => {
    const exactId = typeof req.query.id === "string" ? req.query.id.trim() : "";
    const term = typeof req.query.q === "string" ? req.query.q : "";

    const failure = (reason: "invalid_query" | "unconfigured" | "unavailable", detail?: string): void => {
      if (reason === "invalid_query") {
        res.status(400).json({
          error: "Enter at least 2 characters to search LiveDB_ACE doctors.",
        });
        return;
      }
      if (detail) {
        logger.warn(
          { reason, detail, query: exactId || term.trim(), source: "LiveDB_ACE" },
          "Hospital doctor directory query failed",
        );
      }
      res.json({
        status: reason,
        query: exactId || term.trim(),
        doctors: [],
        truncated: false,
        message:
          reason === "unconfigured"
            ? "LiveDB_ACE is not configured on this Portal, so doctor search is unavailable."
            : "LiveDB_ACE could not be reached. Save the account anyway and link it later.",
      });
    };

    try {
      let doctors: HospitalDoctor[];
      let truncated = false;

      if (exactId) {
        const lookup = await hisDoctorsRepo.findHospitalDoctorByDatacenterId(exactId);
        if (lookup.ok === false) {
          failure(lookup.reason, lookup.detail);
          return;
        }
        doctors = lookup.doctor ? [lookup.doctor] : [];
      } else {
        const search = await hisDoctorsRepo.searchHospitalDoctors(term);
        if (search.ok === false) {
          failure(search.reason, search.detail);
          return;
        }
        doctors = search.rows;
        truncated = search.truncated;
      }

      const owners = await usersRepo.findHisDatacenterOwners(
        doctors.map((doctor) => doctor.datacenterId),
      );
      res.json({
        status: "ok",
        query: exactId || term.trim(),
        doctors: doctors.map((doctor) => ({
          ...doctor,
          linkedTo: owners.get(doctor.datacenterId) ?? null,
        })),
        truncated,
      });
    } catch (err) {
      logger.error({ err, query: exactId || term.trim() }, "Hospital doctor directory route failed");
      res.status(500).json({ error: "Unable to search LiveDB_ACE doctors." });
    }
  },
);

/** Public: active departments for staff login / create forms. */
router.get("/departments", async (_req, res): Promise<void> => {
  try {
    const rows = await departmentsRepo.listDepartments({ activeOnly: true });
    res.json({ data: rows.map(formatDepartment) });
  } catch {
    res.status(500).json({ error: "Unable to load departments." });
  }
});

router.get("/admin/departments", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  try {
    const rows = await departmentsRepo.listDepartments();
    res.json({ data: rows.map(formatDepartment) });
  } catch {
    res.status(500).json({ error: "Unable to load departments." });
  }
});

router.post("/admin/departments", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const name = String(req.body?.name ?? "").trim();
  const codeInput = String(req.body?.code ?? "").trim();
  const resultScope = String(req.body?.resultScope ?? "other");
  if (!name) {
    res.status(400).json({ error: "Department name is required." });
    return;
  }
  if (!["all", "laboratory", "radiology", "other"].includes(resultScope)) {
    res.status(400).json({ error: "Invalid result scope." });
    return;
  }
  if (!(await departmentsRepo.tableExists())) {
    res.status(503).json({
      error: "Departments table missing. Run docs/migration/sql/006_create_departments.sql in SSMS.",
    });
    return;
  }
  try {
    const created = await departmentsRepo.insertDepartment({
      code: codeInput || name,
      name,
      resultScope: resultScope as "all" | "laboratory" | "radiology" | "other",
      sortOrder: Number(req.body?.sortOrder ?? 100),
      isActive: req.body?.isActive !== false,
    });
    await seedPermissionsForDepartment(created.code, {
      audit: created.resultScope === "all",
      archive: created.resultScope === "all",
    });
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Created department: ${created.code}`,
    });
    res.status(201).json(formatDepartment(created));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not create department.";
    if (message.toLowerCase().includes("unique") || message.includes("UQ_departments_code")) {
      res.status(409).json({ error: "A department with this code already exists." });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.patch("/admin/departments/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid department id." });
    return;
  }
  const patch: {
    name?: string;
    isActive?: boolean;
    sortOrder?: number;
    resultScope?: "all" | "laboratory" | "radiology" | "other";
  } = {};
  if (req.body?.name !== undefined) patch.name = String(req.body.name);
  if (req.body?.isActive !== undefined) patch.isActive = Boolean(req.body.isActive);
  if (req.body?.sortOrder !== undefined) patch.sortOrder = Number(req.body.sortOrder);
  if (req.body?.resultScope !== undefined) {
    const scope = String(req.body.resultScope);
    if (!["all", "laboratory", "radiology", "other"].includes(scope)) {
      res.status(400).json({ error: "Invalid result scope." });
      return;
    }
    patch.resultScope = scope as "all" | "laboratory" | "radiology" | "other";
  }
  try {
    const updated = await departmentsRepo.updateDepartment(id, patch);
    if (!updated) {
      res.status(404).json({ error: "Department not found." });
      return;
    }
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Updated department: ${updated.code}`,
    });
    res.json(formatDepartment(updated));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Could not update department." });
  }
});

router.get("/admin/overview", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  try {
    const overview = await adminOverviewRepo.getAdminOverview();
    res.json({
      metrics: overview.metrics,
      activity: overview.activity.map((item) => ({
        id: item.id,
        action: item.action,
        userId: item.userId ?? null,
        userName: item.userName ?? null,
        patientHisId: item.patientHisId ?? null,
        resultId: item.resultId ?? null,
        ipAddress: item.ipAddress,
        details: item.details ?? null,
        createdAt: item.createdAt.toISOString(),
      })),
      recentRegistrations: overview.recentRegistrations,
      pendingResults: overview.pendingResults,
      systemOverview: overview.systemOverview,
      systemHealth: overview.systemHealth,
      storage: overview.storage,
      messagingAvailable: overview.messagingAvailable,
    });
  } catch {
    res.status(500).json({ error: "Unable to load dashboard data." });
  }
});

router.get("/admin/monitor", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  try {
    const snapshot = await adminOpsRepo.getAdminMonitorSnapshot();
    res.json(snapshot);
  } catch {
    res.status(500).json({ error: "Unable to load monitor data." });
  }
});

router.get("/admin/notifications", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  try {
    const items = await adminOpsRepo.getAdminNotifications();
    res.json({ data: items });
  } catch {
    res.status(500).json({ error: "Unable to load notifications." });
  }
});

/** Patient-portal switches shown under Roles & Permissions → Patient portal. */
router.get("/admin/portal-settings", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  res.json({
    installed: await portalSettingsRepo.schemaReady(),
    patientMessagesEnabled: await portalSettingsRepo.getSetting("patient_messages_enabled"),
  });
});

router.put("/admin/portal-settings", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const enabled = req.body?.patientMessagesEnabled;
  if (typeof enabled !== "boolean") {
    res.status(400).json({ error: "patientMessagesEnabled must be true or false." });
    return;
  }
  if (!(await portalSettingsRepo.schemaReady())) {
    res.status(503).json({
      error: "Patient portal switches need docs/migration/sql/033_capture_location_and_portal_settings.sql run against ACE_ResultsPortal.",
      code: "PORTAL_SETTINGS_UNAVAILABLE",
    });
    return;
  }
  await setPatientMessagesEnabled(enabled, { id: req.user!.userId, name: req.user!.username });
  await logAudit({
    action: "edit",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    details: JSON.stringify({ operation: "portal_setting", key: "patient_messages_enabled", enabled }),
  });
  res.json({ installed: true, patientMessagesEnabled: enabled });
});

router.get("/admin/role-permissions", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  try {
    const matrix = await rolePermissionsRepo.getRolePermissionsMatrix();
    res.json(matrix);
  } catch {
    res.status(500).json({ error: "Unable to load role permissions." });
  }
});

router.put("/admin/role-permissions", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const rows = Array.isArray(req.body?.rows) ? (req.body.rows as RolePermissionRow[]) : null;
  if (!rows || rows.length === 0) {
    res.status(400).json({ error: "rows array is required" });
    return;
  }

  const allowedRoles = new Set(await listRbacRoles());
  for (const row of rows) {
    if (!allowedRoles.has(row.role)) {
      res.status(400).json({ error: `Invalid role: ${String(row.role)}` });
      return;
    }
    for (const key of ROLE_PERMISSION_KEYS) {
      if (typeof row[key] !== "boolean") {
        res.status(400).json({ error: `Invalid permission value for ${row.role}.${key}` });
        return;
      }
    }
  }

  try {
    const matrix = await rolePermissionsRepo.saveRolePermissionsMatrix(rows, req.user?.userId ?? null);
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: "Admin updated role permissions matrix",
    });
    res.json(matrix);
  } catch {
    res.status(500).json({ error: "Unable to save role permissions." });
  }
});

/** Access code expiry for the results shown on Admin > Results Management (max 200 ids). */
router.get("/admin/results/access-code-expiry", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const raw = String(req.query.resultIds ?? "");
  const ids = [...new Set(raw.split(",").map((part) => Number(part.trim())))]
    .filter((id) => Number.isInteger(id) && id > 0)
    .slice(0, 200);
  if (!(await accessCodeExpirySchemaReady())) {
    res.json({ ready: false, message: ACCESS_CODE_EXPIRY_SCHEMA_MESSAGE, items: [] });
    return;
  }
  const rules = await resultAccessCodeExpiryRepo.listForResults(ids);
  const now = new Date();
  const items = (
    await Promise.all(
      ids.map(async (id) => {
        const result = await resultsRepo.findResultById(id);
        if (!result) return null;
        const rule = rules.get(id);
        const expiresAt = accessCodeExpiresAt(result, rule);
        return {
          resultId: id,
          durationDays: rule?.durationDays ?? null,
          hasCode: Boolean(result.accessCodeHash),
          expiresAt: expiresAt ? expiresAt.toISOString() : null,
          expired: isExpiredAt(expiresAt, now),
        };
      }),
    )
  ).filter((item) => item != null);
  res.json({ ready: true, items });
});

/** Code lifetime applied automatically to newly uploaded results (null = never expires). */
router.get("/admin/results/access-code-expiry/default", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  if (!(await accessCodeExpirySchemaReady())) {
    res.json({ ready: false, message: ACCESS_CODE_EXPIRY_SCHEMA_MESSAGE, durationDays: null });
    return;
  }
  res.json({ ready: true, durationDays: await resultAccessCodeExpiryRepo.getDefaultDays() });
});

router.put("/admin/results/access-code-expiry/default", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const parsed = parseDefaultExpiryRequest(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  if (!(await accessCodeExpirySchemaReady())) {
    res.status(503).json({ error: ACCESS_CODE_EXPIRY_SCHEMA_MESSAGE });
    return;
  }
  await resultAccessCodeExpiryRepo.setDefaultDays(parsed.durationDays, req.user!.userId);
  await logAuditBestEffort({
    action: "edit",
    req,
    userId: req.user?.userId,
    userName: req.user?.username,
    details: `Set default document access code expiry for new uploads (${
      parsed.durationDays != null ? `${parsed.durationDays} day(s)` : "never expires"
    })`,
  });
  res.json({ ready: true, durationDays: parsed.durationDays });
});

router.put("/admin/results/access-code-expiry", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const parsed = parseAccessCodeExpiryRequest(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  if (!(await accessCodeExpirySchemaReady())) {
    res.status(503).json({ error: ACCESS_CODE_EXPIRY_SCHEMA_MESSAGE });
    return;
  }
  const updated = parsed.target.all
    ? await resultAccessCodeExpiryRepo.setForAllResults(parsed.durationDays, req.user!.userId)
    : await resultAccessCodeExpiryRepo.setForResults(parsed.target.resultIds, parsed.durationDays, req.user!.userId);
  await logAuditBestEffort({
    action: "edit",
    req,
    userId: req.user?.userId,
    userName: req.user?.username,
    details: `Set document access code expiry (${
      parsed.durationDays != null ? `${parsed.durationDays} day(s)` : "never expires"
    }) for ${parsed.target.all ? "all results" : `${parsed.target.resultIds.length} result(s)`}`,
  });
  res.json({ updated, cleared: parsed.durationDays == null });
});

const OUR_DOCTORS_MISSING_MESSAGE =
  "The Our Doctors directory is not set up yet. Run docs/migration/sql/034_create_hospital_doctors.sql in SSMS.";

const IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
/** A background-removed PNG at 512 px is far larger than the same face as a JPEG, so the ceiling is generous. */
const MAX_OUR_DOCTOR_PHOTO_LEN = 1_500_000;
const MAX_OUR_DOCTOR_DESCRIPTION_LEN = 2_000;
/** A promotion slide is full-width artwork, so it gets a larger ceiling than a profile avatar. */
const MAX_PROMOTION_IMAGE_LEN = 1_500_000;
const MAX_PROMOTION_TITLE_LEN = 150;
const MAX_FAQ_QUESTION_LEN = 300;
const MAX_FAQ_ANSWER_LEN = 2_000;

function parseOurDoctorPhotoInput(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, error: "Invalid profile photo." };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_OUR_DOCTOR_PHOTO_LEN) {
    return { ok: false, error: "Profile photo is too large. Please choose a smaller image." };
  }
  if (!IMAGE_DATA_URL_RE.test(trimmed)) {
    return { ok: false, error: "Profile photo must be a JPG, PNG, or WebP image." };
  }
  return { ok: true, value: trimmed };
}

/** Unlike a doctor photo, a slide cannot exist without its image — the image is the content. */
function parseRequiredImageInput(
  raw: unknown,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: `${label} must be an image.` };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: `${label} is required.` };
  if (trimmed.length > MAX_PROMOTION_IMAGE_LEN) {
    return { ok: false, error: `${label} is too large. Please choose a smaller image.` };
  }
  if (!IMAGE_DATA_URL_RE.test(trimmed)) {
    return { ok: false, error: `${label} must be a JPG, PNG, or WebP image.` };
  }
  return { ok: true, value: trimmed };
}

function parseRequiredTextField(raw: unknown, label: string, max: number): { ok: true; value: string } | { ok: false; error: string } {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { ok: false, error: `${label} is required.` };
  if (value.length > max) return { ok: false, error: `${label} is too long (max ${max} characters).` };
  return { ok: true, value };
}

/** Unlike name and specialty, the description is optional: blank means "no description yet". */
function parseOurDoctorDescriptionInput(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, error: "Description must be text." };
  const value = raw.trim();
  if (!value) return { ok: true, value: null };
  if (value.length > MAX_OUR_DOCTOR_DESCRIPTION_LEN) {
    return {
      ok: false,
      error: `Description is too long (max ${MAX_OUR_DOCTOR_DESCRIPTION_LEN} characters).`,
    };
  }
  return { ok: true, value };
}

router.get("/admin/our-doctors", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  if (!(await ourDoctorsRepo.tableExists())) {
    res.status(503).json({ error: OUR_DOCTORS_MISSING_MESSAGE });
    return;
  }
  try {
    const rows = await ourDoctorsRepo.listDoctors();
    res.json({ data: rows.map(formatOurDoctor) });
  } catch {
    res.status(500).json({ error: "Unable to load doctors." });
  }
});

router.post("/admin/our-doctors", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const parsedName = parseRequiredTextField(req.body?.fullName, "Doctor name", 150);
  if (!parsedName.ok) {
    res.status(400).json({ error: parsedName.error });
    return;
  }
  const parsedSpecialty = parseRequiredTextField(req.body?.specialty, "Specialty", 120);
  if (!parsedSpecialty.ok) {
    res.status(400).json({ error: parsedSpecialty.error });
    return;
  }
  const parsedDescription = parseOurDoctorDescriptionInput(req.body?.description);
  if (!parsedDescription.ok) {
    res.status(400).json({ error: parsedDescription.error });
    return;
  }
  let photoDataUrl: string | null = null;
  if (req.body?.photoDataUrl !== undefined) {
    const parsedPhoto = parseOurDoctorPhotoInput(req.body.photoDataUrl);
    if (!parsedPhoto.ok) {
      res.status(400).json({ error: parsedPhoto.error });
      return;
    }
    photoDataUrl = parsedPhoto.value;
  }
  if (!(await ourDoctorsRepo.tableExists())) {
    res.status(503).json({ error: OUR_DOCTORS_MISSING_MESSAGE });
    return;
  }
  try {
    const created = await ourDoctorsRepo.insertDoctor({
      fullName: parsedName.value,
      specialty: parsedSpecialty.value,
      description: parsedDescription.value,
      photoDataUrl,
      isActive: req.body?.isActive !== false,
    });
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Added Our Doctors entry: ${created.fullName} (${created.specialty})`,
    });
    res.status(201).json(formatOurDoctor(created));
  } catch {
    res.status(400).json({ error: "Could not add doctor." });
  }
});

router.patch("/admin/our-doctors/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid doctor id." });
    return;
  }
  if (!(await ourDoctorsRepo.tableExists())) {
    res.status(503).json({ error: OUR_DOCTORS_MISSING_MESSAGE });
    return;
  }
  const patch: {
    fullName?: string;
    specialty?: string;
    description?: string | null;
    photoDataUrl?: string | null;
    isActive?: boolean;
  } = {};
  if (req.body?.fullName !== undefined) {
    const parsed = parseRequiredTextField(req.body.fullName, "Doctor name", 150);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.fullName = parsed.value;
  }
  if (req.body?.specialty !== undefined) {
    const parsed = parseRequiredTextField(req.body.specialty, "Specialty", 120);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.specialty = parsed.value;
  }
  if (req.body?.description !== undefined) {
    const parsed = parseOurDoctorDescriptionInput(req.body.description);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.description = parsed.value;
  }
  if (req.body?.photoDataUrl !== undefined) {
    const parsedPhoto = parseOurDoctorPhotoInput(req.body.photoDataUrl);
    if (!parsedPhoto.ok) {
      res.status(400).json({ error: parsedPhoto.error });
      return;
    }
    patch.photoDataUrl = parsedPhoto.value;
  }
  if (req.body?.isActive !== undefined) {
    patch.isActive = Boolean(req.body.isActive);
  }
  try {
    const updated = await ourDoctorsRepo.updateDoctor(id, patch);
    if (!updated) {
      res.status(404).json({ error: "Doctor not found." });
      return;
    }
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Updated Our Doctors entry: ${updated.fullName}`,
    });
    res.json(formatOurDoctor(updated));
  } catch {
    res.status(400).json({ error: "Could not update doctor." });
  }
});

router.delete("/admin/our-doctors/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid doctor id." });
    return;
  }
  if (!(await ourDoctorsRepo.tableExists())) {
    res.status(503).json({ error: OUR_DOCTORS_MISSING_MESSAGE });
    return;
  }
  try {
    const deleted = await ourDoctorsRepo.deleteDoctor(id);
    if (!deleted) {
      res.status(404).json({ error: "Doctor not found." });
      return;
    }
    await logAuditBestEffort({
      action: "delete",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Deleted Our Doctors entry #${id}`,
    });
    res.json({ deleted: true });
  } catch {
    res.status(500).json({ error: "Could not delete doctor." });
  }
});

/* ---------------------------------------------------------------------------
 * Promotions and Updates — the banner slides the patient dashboard carousel shows.
 * ------------------------------------------------------------------------ */

const PROMOTIONS_MISSING_MESSAGE =
  "The Promotions list is not set up yet. Run docs/migration/sql/036_create_portal_promotions.sql in SSMS.";

router.get("/admin/promotions", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  if (!(await promotionsRepo.tableExists())) {
    res.status(503).json({ error: PROMOTIONS_MISSING_MESSAGE });
    return;
  }
  try {
    const rows = await promotionsRepo.listPromotions();
    res.json({ data: rows.map(formatPromotion) });
  } catch {
    res.status(500).json({ error: "Unable to load promotions." });
  }
});

router.post("/admin/promotions", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const parsedTitle = parseRequiredTextField(req.body?.title, "Promotion title", MAX_PROMOTION_TITLE_LEN);
  if (!parsedTitle.ok) {
    res.status(400).json({ error: parsedTitle.error });
    return;
  }
  const parsedImage = parseRequiredImageInput(req.body?.imageDataUrl, "Promotion image");
  if (!parsedImage.ok) {
    res.status(400).json({ error: parsedImage.error });
    return;
  }
  if (!(await promotionsRepo.tableExists())) {
    res.status(503).json({ error: PROMOTIONS_MISSING_MESSAGE });
    return;
  }
  try {
    const created = await promotionsRepo.insertPromotion({
      title: parsedTitle.value,
      imageDataUrl: parsedImage.value,
      isActive: req.body?.isActive !== false,
      sortOrder: Number.isInteger(Number(req.body?.sortOrder)) ? Number(req.body.sortOrder) : 0,
    });
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Added promotion: ${created.title}`,
    });
    if (created.isActive) queuePortalPromotionNotification(created);
    res.status(201).json(formatPromotion(created));
  } catch {
    res.status(400).json({ error: "Could not add promotion." });
  }
});

router.patch("/admin/promotions/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid promotion id." });
    return;
  }
  if (!(await promotionsRepo.tableExists())) {
    res.status(503).json({ error: PROMOTIONS_MISSING_MESSAGE });
    return;
  }
  const patch: { title?: string; imageDataUrl?: string; isActive?: boolean; sortOrder?: number } = {};
  if (req.body?.title !== undefined) {
    const parsed = parseRequiredTextField(req.body.title, "Promotion title", MAX_PROMOTION_TITLE_LEN);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.title = parsed.value;
  }
  if (req.body?.imageDataUrl !== undefined) {
    const parsed = parseRequiredImageInput(req.body.imageDataUrl, "Promotion image");
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.imageDataUrl = parsed.value;
  }
  if (req.body?.isActive !== undefined) {
    patch.isActive = Boolean(req.body.isActive);
  }
  if (req.body?.sortOrder !== undefined && Number.isInteger(Number(req.body.sortOrder))) {
    patch.sortOrder = Number(req.body.sortOrder);
  }
  if (Object.keys(patch).length === 0) {
    res.status(400).json({ error: "Nothing to update." });
    return;
  }
  try {
    const updated = await promotionsRepo.updatePromotion(id, patch);
    if (!updated) {
      res.status(404).json({ error: "Promotion not found." });
      return;
    }
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Updated promotion: ${updated.title}`,
    });
    // Activating announces, deactivating withdraws. Dedupe keeps repeated saves quiet.
    if (patch.isActive === true) queuePortalPromotionNotification(updated);
    if (patch.isActive === false) queuePortalPromotionNotificationWithdrawal(id);
    res.json(formatPromotion(updated));
  } catch {
    res.status(400).json({ error: "Could not update promotion." });
  }
});

router.delete("/admin/promotions/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid promotion id." });
    return;
  }
  if (!(await promotionsRepo.tableExists())) {
    res.status(503).json({ error: PROMOTIONS_MISSING_MESSAGE });
    return;
  }
  try {
    const deleted = await promotionsRepo.deletePromotion(id);
    if (!deleted) {
      res.status(404).json({ error: "Promotion not found." });
      return;
    }
    await logAuditBestEffort({
      action: "delete",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Deleted promotion #${id}`,
    });
    queuePortalPromotionNotificationWithdrawal(id);
    res.json({ deleted: true });
  } catch {
    res.status(500).json({ error: "Could not delete promotion." });
  }
});

/* ---------------------------------------------------------------------------
 * FAQs — the question list the patient dashboard opens in a dialog.
 * ------------------------------------------------------------------------ */

const FAQS_MISSING_MESSAGE =
  "The FAQ list is not set up yet. Run docs/migration/sql/037_create_portal_faqs.sql in SSMS.";

router.get("/admin/faqs", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  if (!(await faqsRepo.tableExists())) {
    res.status(503).json({ error: FAQS_MISSING_MESSAGE });
    return;
  }
  try {
    const rows = await faqsRepo.listFaqs();
    res.json({ data: rows.map(formatFaq) });
  } catch {
    res.status(500).json({ error: "Unable to load FAQs." });
  }
});

router.post("/admin/faqs", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const parsedQuestion = parseRequiredTextField(req.body?.question, "Question", MAX_FAQ_QUESTION_LEN);
  if (!parsedQuestion.ok) {
    res.status(400).json({ error: parsedQuestion.error });
    return;
  }
  const parsedAnswer = parseRequiredTextField(req.body?.answer, "Answer", MAX_FAQ_ANSWER_LEN);
  if (!parsedAnswer.ok) {
    res.status(400).json({ error: parsedAnswer.error });
    return;
  }
  if (!(await faqsRepo.tableExists())) {
    res.status(503).json({ error: FAQS_MISSING_MESSAGE });
    return;
  }
  try {
    const created = await faqsRepo.insertFaq({
      question: parsedQuestion.value,
      answer: parsedAnswer.value,
      isActive: req.body?.isActive !== false,
      sortOrder: Number.isInteger(Number(req.body?.sortOrder)) ? Number(req.body.sortOrder) : 0,
    });
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Added FAQ: ${created.question}`,
    });
    res.status(201).json(formatFaq(created));
  } catch {
    res.status(400).json({ error: "Could not add FAQ." });
  }
});

router.patch("/admin/faqs/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid FAQ id." });
    return;
  }
  if (!(await faqsRepo.tableExists())) {
    res.status(503).json({ error: FAQS_MISSING_MESSAGE });
    return;
  }
  const patch: { question?: string; answer?: string; isActive?: boolean; sortOrder?: number } = {};
  if (req.body?.question !== undefined) {
    const parsed = parseRequiredTextField(req.body.question, "Question", MAX_FAQ_QUESTION_LEN);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.question = parsed.value;
  }
  if (req.body?.answer !== undefined) {
    const parsed = parseRequiredTextField(req.body.answer, "Answer", MAX_FAQ_ANSWER_LEN);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    patch.answer = parsed.value;
  }
  if (req.body?.isActive !== undefined) {
    patch.isActive = Boolean(req.body.isActive);
  }
  if (req.body?.sortOrder !== undefined && Number.isInteger(Number(req.body.sortOrder))) {
    patch.sortOrder = Number(req.body.sortOrder);
  }
  if (Object.keys(patch).length === 0) {
    res.status(400).json({ error: "Nothing to update." });
    return;
  }
  try {
    const updated = await faqsRepo.updateFaq(id, patch);
    if (!updated) {
      res.status(404).json({ error: "FAQ not found." });
      return;
    }
    await logAuditBestEffort({
      action: "edit",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Updated FAQ: ${updated.question}`,
    });
    res.json(formatFaq(updated));
  } catch {
    res.status(400).json({ error: "Could not update FAQ." });
  }
});

router.delete("/admin/faqs/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid FAQ id." });
    return;
  }
  if (!(await faqsRepo.tableExists())) {
    res.status(503).json({ error: FAQS_MISSING_MESSAGE });
    return;
  }
  try {
    const deleted = await faqsRepo.deleteFaq(id);
    if (!deleted) {
      res.status(404).json({ error: "FAQ not found." });
      return;
    }
    await logAuditBestEffort({
      action: "delete",
      req,
      userId: req.user?.userId,
      userName: req.user?.username,
      details: `Deleted FAQ #${id}`,
    });
    res.json({ deleted: true });
  } catch {
    res.status(500).json({ error: "Could not delete FAQ." });
  }
});

export default router;
