import { Router } from "express";
import { authSessionsRepo, usersRepo, departmentsRepo } from "@workspace/db";
import {
  ListUsersQueryParams,
  GetUserParams,
  UpdateUserParams,
  DeleteUserParams,
  ResetUserPasswordParams,
  CreateUserBody,
  UpdateUserBody,
  ResetUserPasswordBody,
} from "@workspace/api-zod";
import { PORTAL_USER_ROLE } from "@workspace/db";
import { requireAuth, requireRole } from "../middlewares/auth";
import { hashPassword } from "../lib/auth";
import { isAccountStatusRole } from "../lib/account-status";
import { logAudit } from "../lib/audit";
import { formatUser } from "../lib/formatters";
import { physicianName } from "../lib/formatters";
import type { UserRole } from "@workspace/db";

const router = Router();

async function assertAssignableRole(role: string): Promise<string | null> {
  if (role === "super_admin" || role === "physician") return null;
  if (role === "patient") return "Cannot create patient accounts from staff user admin.";
  const department = await departmentsRepo.findDepartmentByCode(role);
  if (!department) {
    return "Unknown department. Add it under Admin → Departments first.";
  }
  if (!department.isActive) {
    return "That department is inactive.";
  }
  return null;
}

const SCHEDULER_DOCTOR_ID_SCHEMA_MSG =
  "Doctor accounts need docs/migration/sql/024_user_scheduler_doctor_id.sql before a ShanScheduler doctor ID can be stored.";

function parseSchedulerDoctorIdInput(value: unknown):
  | { ok: true; value: string | null }
  | { ok: false; error: string } {
  const raw = value == null ? "" : String(value).trim();
  if (!raw) return { ok: true, value: null };
  const normalized = usersRepo.normalizeSchedulerDoctorId(raw);
  if (!normalized) {
    return {
      ok: false,
      error:
        "Scheduler Doctor ID must be 50 characters or fewer, using letters, numbers, dots, dashes or underscores (for example DOC-3001).",
    };
  }
  return { ok: true, value: normalized };
}

/**
 * Shared by POST and PATCH: the link column must exist, and no other active
 * doctor account may already claim the same ShanScheduler doctor.
 */
async function schedulerDoctorLinkProblem(
  doctorId: string,
  keepUserId: number | null,
): Promise<{ status: number; error: string } | null> {
  if (!(await usersRepo.schedulerDoctorIdColumnExists())) {
    return { status: 503, error: SCHEDULER_DOCTOR_ID_SCHEMA_MSG };
  }
  const owners = await usersRepo.findSchedulerDoctorOwners([doctorId]);
  const owner = owners.get(doctorId);
  if (owner && owner.userId !== keepUserId) {
    return {
      status: 409,
      error: `${doctorId} is already linked to ${owner.username}. Unlink that account first.`,
    };
  }
  return null;
}

const HIS_DATACENTER_ID_SCHEMA_MSG =
  "Doctor payment records need docs/migration/sql/025_user_his_datacenter_id.sql run against ACE_ResultsPortal before an account can be linked to the hospital payroll record.";

/** Absent (staff accounts, doctors not yet linked) and null both mean "no payroll link". */
export function parseHisDatacenterIdInput(value: unknown):
  | { ok: true; value: number | null }
  | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  const normalized = usersRepo.normalizeHisDatacenterId(value);
  if (normalized === null) {
    return {
      ok: false,
      error:
        "HIS Datacenter ID must be a whole number greater than zero, taken from the doctor's FK_psDatacenter in LiveDB_ACE.",
    };
  }
  return { ok: true, value: normalized };
}

/** The link column has to exist before any account can claim a payroll identity. */
async function hisDatacenterLinkProblem(): Promise<{ status: number; error: string } | null> {
  if (!(await usersRepo.hisDatacenterIdColumnExists())) {
    return { status: 503, error: HIS_DATACENTER_ID_SCHEMA_MSG };
  }
  return null;
}

function statusAuditDetails(input: {
  targetUserId: number;
  targetUsername: string;
  previousActive: boolean;
  nextActive: boolean;
}): string {
  return JSON.stringify({
    operation: "account_status",
    targetUserId: input.targetUserId,
    targetUsername: input.targetUsername,
    previousStatus: input.previousActive ? "active" : "inactive",
    newStatus: input.nextActive ? "active" : "inactive",
  });
}

router.get("/users", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const params = ListUsersQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const { role, isActive, search, page = 1, limit = 20 } = params.data;
  // Patient Portal identities are not employee accounts. Staff/Doctor admin must not list them.
  if (role === PORTAL_USER_ROLE) {
    res.json({ data: [], total: 0, page, limit });
    return;
  }
  const result = await usersRepo.listUsers({
    role,
    isActive,
    search,
    page,
    limit,
    excludeRoles: role ? undefined : [PORTAL_USER_ROLE],
  });
  const schedulerDoctorIds = await usersRepo.findSchedulerDoctorIdsByIds(
    result.data.map((user) => user.id),
  );
  const hisDatacenterIds = await usersRepo.findHisDatacenterIdsByIds(
    result.data.map((user) => user.id),
  );
  res.json({
    data: result.data.map((user) => ({
      ...formatUser(user),
      schedulerDoctorId: schedulerDoctorIds.get(user.id) ?? null,
      hisDatacenterId: hisDatacenterIds.get(user.id) ?? null,
    })),
    total: result.total,
    page,
    limit,
  });
});

router.post("/users", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const parsed = CreateUserBody.safeParse(req.body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = first?.path?.join(".") || "input";
    const hint =
      field === "password"
        ? "Password must be at least 8 characters"
        : field === "username"
          ? "Username must be at least 3 characters"
          : first?.message || "Invalid account details";
    res.status(400).json({ error: hint });
    return;
  }

  const roleError = await assertAssignableRole(parsed.data.role);
  if (roleError) {
    res.status(400).json({ error: roleError });
    return;
  }

  const existing = await usersRepo.findUserByUsername(parsed.data.username);
  if (existing) {
    res.status(409).json({ error: "Username already exists" });
    return;
  }

  const schedulerDoctor = parseSchedulerDoctorIdInput(parsed.data.schedulerDoctorId);
  if (!schedulerDoctor.ok) {
    res.status(400).json({ error: schedulerDoctor.error });
    return;
  }
  if (schedulerDoctor.value !== null) {
    if (parsed.data.role !== "physician") {
      res.status(400).json({ error: "Only doctor accounts can be linked to a ShanScheduler doctor." });
      return;
    }
    const problem = await schedulerDoctorLinkProblem(schedulerDoctor.value, null);
    if (problem) {
      res.status(problem.status).json({ error: problem.error });
      return;
    }
  }

  const hisDatacenter = parseHisDatacenterIdInput(parsed.data.hisDatacenterId);
  if (!hisDatacenter.ok) {
    res.status(400).json({ error: hisDatacenter.error });
    return;
  }
  if (hisDatacenter.value !== null) {
    if (parsed.data.role !== "physician") {
      res.status(400).json({ error: "Only doctor accounts can be linked to a hospital payroll record." });
      return;
    }
    const hisProblem = await hisDatacenterLinkProblem();
    if (hisProblem) {
      res.status(hisProblem.status).json({ error: hisProblem.error });
      return;
    }
  }

  const passwordHash = await hashPassword(parsed.data.password);
  let user;
  try {
    user = await usersRepo.insertUser({
      username: parsed.data.username,
      passwordHash,
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      email: parsed.data.email ?? null,
      role: parsed.data.role as UserRole,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (message.includes("CK_users_role")) {
      res.status(400).json({
        error:
          "Database role constraint rejects this role. Run docs/migration/sql/006_create_departments.sql in SSMS, then retry.",
      });
      return;
    }
    throw err;
  }

  if (schedulerDoctor.value !== null) {
    await usersRepo.setUserSchedulerDoctorId(user.id, schedulerDoctor.value);
  }
  if (hisDatacenter.value !== null) {
    await usersRepo.setHisDatacenterId(user.id, hisDatacenter.value);
  }

  await logAudit({
    action: "upload",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    details:
      `Created user: ${user.username}` +
      (schedulerDoctor.value !== null ? ` schedulerDoctorId=${schedulerDoctor.value}` : "") +
      (hisDatacenter.value !== null ? ` hisDatacenterId=${hisDatacenter.value}` : ""),
  });

  res.status(201).json({
    ...formatUser(user),
    schedulerDoctorId: schedulerDoctor.value,
    hisDatacenterId: hisDatacenter.value,
  });
});

router.get("/users/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const params = GetUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const user = await usersRepo.findUserById(params.data.id);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({
    ...formatUser(user),
    schedulerDoctorId: await usersRepo.findSchedulerDoctorId(user.id),
    hisDatacenterId: await usersRepo.findHisDatacenterId(user.id),
  });
});

router.patch("/users/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const params = UpdateUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateUserBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (parsed.data.role) {
    const roleError = await assertAssignableRole(parsed.data.role);
    if (roleError) {
      res.status(400).json({ error: roleError });
      return;
    }
  }

  const existing = await usersRepo.findUserById(params.data.id);
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  if (parsed.data.isActive !== undefined && !isAccountStatusRole(existing.role)) {
    res.status(403).json({ error: "Account status can only be changed for staff and doctor accounts." });
    return;
  }

  if (parsed.data.isActive === false && existing.id === req.user!.userId) {
    res.status(400).json({ error: "You cannot deactivate your own account" });
    return;
  }

  const linksSchedulerDoctor = parsed.data.schedulerDoctorId !== undefined;
  const schedulerDoctor = linksSchedulerDoctor
    ? parseSchedulerDoctorIdInput(parsed.data.schedulerDoctorId)
    : { ok: true as const, value: null };
  if (!schedulerDoctor.ok) {
    res.status(400).json({ error: schedulerDoctor.error });
    return;
  }
  const linksHisDatacenter = parsed.data.hisDatacenterId !== undefined;
  const hisDatacenter = linksHisDatacenter
    ? parseHisDatacenterIdInput(parsed.data.hisDatacenterId)
    : { ok: true as const, value: null };
  if (!hisDatacenter.ok) {
    res.status(400).json({ error: hisDatacenter.error });
    return;
  }
  const nextRole = parsed.data.role ?? existing.role;
  if (linksSchedulerDoctor && schedulerDoctor.value !== null && nextRole !== "physician") {
    res.status(400).json({ error: "Only doctor accounts can be linked to a ShanScheduler doctor." });
    return;
  }
  if (linksHisDatacenter && hisDatacenter.value !== null && nextRole !== "physician") {
    res.status(400).json({ error: "Only doctor accounts can be linked to a hospital payroll record." });
    return;
  }
  if (linksSchedulerDoctor && schedulerDoctor.value !== null) {
    const problem = await schedulerDoctorLinkProblem(schedulerDoctor.value, existing.id);
    if (problem) {
      res.status(problem.status).json({ error: problem.error });
      return;
    }
  }
  if (linksHisDatacenter && hisDatacenter.value !== null) {
    const hisProblem = await hisDatacenterLinkProblem();
    if (hisProblem) {
      res.status(hisProblem.status).json({ error: hisProblem.error });
      return;
    }
  }

  const user = await usersRepo.updateUser(params.data.id, {
    firstName: parsed.data.firstName,
    lastName: parsed.data.lastName,
    email: parsed.data.email,
    role: parsed.data.role as UserRole | undefined,
    isActive: parsed.data.isActive,
  });
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  if (parsed.data.isActive === false && isAccountStatusRole(existing.role)) {
    await authSessionsRepo.revokeAllForUser(existing.id);
  }

  const unlinkFromRoleChange =
    !linksSchedulerDoctor && existing.role === "physician" && user.role !== "physician";
  if (linksSchedulerDoctor || unlinkFromRoleChange) {
    await usersRepo.setUserSchedulerDoctorId(
      user.id,
      linksSchedulerDoctor ? schedulerDoctor.value : null,
    );
  }
  const unlinkHisFromRoleChange =
    !linksHisDatacenter && existing.role === "physician" && user.role !== "physician";
  if (linksHisDatacenter || unlinkHisFromRoleChange) {
    await usersRepo.setHisDatacenterId(
      user.id,
      linksHisDatacenter ? hisDatacenter.value : null,
    );
  }
  const schedulerDoctorId = await usersRepo.findSchedulerDoctorId(user.id);
  const hisDatacenterId = await usersRepo.findHisDatacenterId(user.id);

  await logAudit({
    action: "edit",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    details:
      (parsed.data.isActive === undefined
        ? `Updated user: ${user.username}`
        : statusAuditDetails({
            targetUserId: user.id,
            targetUsername: user.username,
            previousActive: existing.isActive,
            nextActive: user.isActive,
          })) +
      (linksSchedulerDoctor || unlinkFromRoleChange
        ? ` schedulerDoctorId=${schedulerDoctorId ?? "none"}`
        : "") +
      (linksHisDatacenter || unlinkHisFromRoleChange
        ? ` hisDatacenterId=${hisDatacenterId ?? "none"}`
        : ""),
  });
  res.json({ ...formatUser(user), schedulerDoctorId, hisDatacenterId });
});

router.delete("/users/:id", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const params = DeleteUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const existing = await usersRepo.findUserById(params.data.id);
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (!isAccountStatusRole(existing.role)) {
    res.status(403).json({ error: "Account status can only be changed for staff and doctor accounts." });
    return;
  }
  if (existing.id === req.user!.userId) {
    res.status(400).json({ error: "You cannot deactivate your own account" });
    return;
  }
  const user = await usersRepo.updateUser(params.data.id, { isActive: false });
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  await authSessionsRepo.revokeAllForUser(user.id);
  await logAudit({
    action: "delete",
    req,
    userId: req.user!.userId,
    userName: req.user!.username,
    details: statusAuditDetails({
      targetUserId: user.id,
      targetUsername: user.username,
      previousActive: existing.isActive,
      nextActive: false,
    }),
  });
  res.json({ message: "User deactivated successfully", ...formatUser(user) });
});

router.post(
  "/users/:id/reset-password",
  requireAuth,
  requireRole("super_admin"),
  async (req, res): Promise<void> => {
    const params = ResetUserPasswordParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const parsed = ResetUserPasswordBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    const user = await usersRepo.setUserPassword(params.data.id, newHash, true);
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    await logAudit({
      action: "edit",
      req,
      userId: req.user!.userId,
      userName: req.user!.username,
      details: `Reset password for user: ${user.username}`,
    });
    res.json({ message: "Password reset successfully" });
  },
);

router.get("/physicians", requireAuth, async (req, res): Promise<void> => {
  const search = typeof req.query.search === "string" ? req.query.search : "";
  const physicians = await usersRepo.listActivePhysicians(search);
  res.json(
    physicians.map((p) => ({
      id: p.id,
      name: physicianName(p.lastName, p.firstName),
      username: p.username,
    })),
  );
});

export default router;
