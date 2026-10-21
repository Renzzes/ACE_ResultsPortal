import {
  resolveStaffDepartment,
  type DepartmentLookup,
  type StaffDepartmentResolution,
} from "./department-resolver";

/**
 * Human-readable staff line for printed/downloaded result headers.
 * Uses the real department name when resolved. Never invents a department.
 */
export function formatStaffDocumentHeaderLabel(resolution: StaffDepartmentResolution): string {
  if (!resolution.ok) {
    return "Staff";
  }
  if (resolution.kind === "department") {
    const name = resolution.department.name?.trim();
    return name ? `Staff – ${name}` : "Staff";
  }
  if (resolution.kind === "global") {
    // Known non-dbo.departments role with an established display label (not fabricated).
    return "Staff – Hospital Operations";
  }
  if (resolution.kind === "not_department" && resolution.role === "physician") {
    return "Staff – Physician";
  }
  return "Staff";
}

export async function resolveStaffDocumentHeaderLabel(
  role: string,
  lookup?: DepartmentLookup,
): Promise<string> {
  const resolution = await resolveStaffDepartment(role, lookup);
  return formatStaffDocumentHeaderLabel(resolution);
}
