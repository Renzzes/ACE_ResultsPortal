import type { ResultCategory, ResultRow, UserRole } from "@workspace/db";
import { roleHasPermission } from "@workspace/db";
import { resolveResultCategoryScope, type DepartmentLookup } from "./department-resolver";
import { AppError } from "./errors";

export const STAFF_ROLES: UserRole[] = [
  "super_admin",
  "medical_records",
  "laboratory",
  "radiology",
  "endoscopy",
  "physician",
];

export {
  categoriesForResultScope,
  resolveResultCategoryScope,
  resolveServerUploadCategory,
  resolveStaffDepartment,
  requestedCategoryWithinScope,
  scopeFailure,
  lookupDepartments,
  type CategoryAuthorization,
  type DepartmentLookup,
  type StaffDepartment,
  type StaffDepartmentResolution,
} from "./department-resolver";

export function canManageUsers(role: string): boolean {
  return roleHasPermission(role, "users");
}

export function canCreatePatients(role: string): boolean {
  // Physicians may have the coarse `patients` flag for assignment-scoped listing,
  // but they must not create portal patient accounts.
  return roleHasPermission(role, "patients") && role !== "physician";
}

export function canEditPatients(role: string): boolean {
  return roleHasPermission(role, "patients") && (role === "super_admin" || role === "medical_records");
}

export function canDeletePatients(role: string): boolean {
  return roleHasPermission(role, "patients") && (role === "super_admin" || role === "medical_records");
}

export function canRegenerateAccessCode(role: string): boolean {
  return roleHasPermission(role, "patients") && role !== "physician";
}

/**
 * Contact-only edit (email + mobile) for the Staff Desk. Same population that may issue
 * document access codes, which need a reachable patient email. Name/DOB stay with canEditPatients.
 */
export function canEditPatientContact(role: string): boolean {
  return roleHasPermission(role, "patients") && role !== "physician" && role !== "patient";
}

export function canAssignPhysicians(role: string): boolean {
  return roleHasPermission(role, "patients") && (role === "super_admin" || role === "medical_records");
}

export function canUploadResults(role: string): boolean {
  // File upload is controlled by the dedicated upload_results Admin permission.
  // Coarse "results" gates release (and other metadata) via canMutateResultMetadata.
  // Archive-result is gated separately by Admin RBAC key `archive` (canArchiveResult).
  return roleHasPermission(role, "upload_results") && role !== "physician" && role !== "patient";
}

export async function canUploadCategory(
  role: string,
  category: string,
  lookup?: DepartmentLookup,
): Promise<boolean> {
  if (!canUploadResults(role)) return false;
  const scope = await resolveResultCategoryScope(role, lookup);
  if (scope.status === "misconfigured") {
    throw new AppError(500, "Unable to authorize this request.");
  }
  if (scope.status !== "ok") return false;
  if (scope.categories === "all") return true;
  return scope.categories.includes(category as ResultCategory);
}

export function canMutateResultMetadata(role: string): boolean {
  return roleHasPermission(role, "results") && role !== "physician";
}

export function canReleaseResult(role: string): boolean {
  return canMutateResultMetadata(role);
}

/**
 * Staff Desk archive-result action and PATCH status=archived.
 * Uses Admin RBAC key `archive` (same key as archive list/restore).
 * The coarse `results` permission alone must not bypass a denied archive flag.
 */
export function canArchiveResult(role: string): boolean {
  if (role === "physician" || role === "patient") return false;
  return roleHasPermission(role, "archive");
}

export function canDeleteResult(role: string): boolean {
  return roleHasPermission(role, "results") && (role === "super_admin" || role === "medical_records");
}

export function canRestoreArchive(role: string): boolean {
  return roleHasPermission(role, "archive");
}

export function canListArchive(role: string): boolean {
  return roleHasPermission(role, "archive");
}

export function canViewAuditLogs(role: string): boolean {
  return roleHasPermission(role, "audit");
}

export function canViewDashboardDetails(role: string): boolean {
  return role === "super_admin" || role === "medical_records";
}

/** Identity evidence (open-result photos, ID documents): Medical Records and administrators only. */
export function canReviewIdentityEvidence(role: string): boolean {
  return role === "super_admin" || role === "medical_records";
}

export function canSearchAsPhysician(role: string): boolean {
  return role === "physician" || role === "super_admin";
}

export function canAccessSystemSettings(role: string): boolean {
  return roleHasPermission(role, "settings");
}

export async function resultInDepartmentScope(
  role: string,
  result: Pick<ResultRow, "category">,
  lookup?: DepartmentLookup,
): Promise<boolean> {
  const scope = await resolveResultCategoryScope(role, lookup);
  if (scope.status === "misconfigured") {
    throw new AppError(500, "Unable to authorize this request.");
  }
  if (scope.status !== "ok") return false;
  if (scope.categories === "all") return true;
  return scope.categories.includes(result.category);
}

export function isDepartmentStaffRole(role: string): boolean {
  return role !== "super_admin" && role !== "physician" && role !== "patient";
}
