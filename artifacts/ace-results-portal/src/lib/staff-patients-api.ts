import { customFetch } from "@workspace/api-client-react";

export type StaffPatientRow = {
  id: number;
  patientHisId: string;
  lastName: string;
  firstName: string;
  middleName?: string | null;
  dateOfBirth: string;
  mobileNumber?: string | null;
  email?: string | null;
  createdAt: string;
  updatedAt: string;
  resultCount?: number;
  assignedPhysicians?: Array<{ id: number; name: string }>;
  portalActive?: boolean;
};

export type StaffPatientDirectorySummary = {
  totalPatients: number;
  registeredThisMonth: number;
  withResults: number;
};

export type StaffPatientListFilter = {
  search?: string;
  page?: number;
  limit?: number;
  hasResults?: boolean;
  hasPhysician?: boolean;
  /** Registration window: inclusive start, exclusive end. */
  registeredFrom?: Date;
  registeredTo?: Date;
};

export function fetchStaffPatientDirectorySummary() {
  return customFetch<StaffPatientDirectorySummary>("/api/patients/directory-summary");
}

export function fetchStaffPatientList(filters: StaffPatientListFilter = {}) {
  const params = new URLSearchParams();
  if (filters.search?.trim()) params.set("search", filters.search.trim());
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.hasResults === true) params.set("hasResults", "1");
  if (filters.hasResults === false) params.set("hasResults", "0");
  if (filters.hasPhysician === true) params.set("hasPhysician", "1");
  if (filters.hasPhysician === false) params.set("hasPhysician", "0");
  if (filters.registeredFrom) params.set("registeredFrom", filters.registeredFrom.toISOString());
  if (filters.registeredTo) params.set("registeredTo", filters.registeredTo.toISOString());
  const qs = params.toString();
  return customFetch<{
    data: StaffPatientRow[];
    total: number;
    page: number;
    limit: number;
  }>(`/api/patients${qs ? `?${qs}` : ""}`);
}

export function patientDisplayName(p: Pick<StaffPatientRow, "lastName" | "firstName" | "middleName">) {
  const middle = p.middleName ? ` ${p.middleName}` : "";
  return `${p.lastName}, ${p.firstName}${middle}`.replace(/\s+/g, " ").trim();
}

export function patientInitials(p: Pick<StaffPatientRow, "lastName" | "firstName">) {
  const a = (p.firstName?.trim()?.[0] ?? "").toUpperCase();
  const b = (p.lastName?.trim()?.[0] ?? "").toUpperCase();
  return `${a}${b}` || "PT";
}

/** Empty-state dash when the directory union has no physicians. */
export function assignedPhysiciansEmptyLabel(
  physicians: StaffPatientRow["assignedPhysicians"],
): string {
  return physicians?.length ? physicians.map((p) => p.name).join(", ") : "—";
}

export type PhysicianSummary = { id: number; name: string; resultCount: number };

/**
 * Patient detail "Assigned Physician": the API's assignedPhysicians (same care-team ∪
 * non-archived result rule as the Patients table), annotated with how many non-archived
 * results each is on. Physicians only on archived results are returned separately.
 */
export function summarizeAssignedPhysicians(
  assigned: ReadonlyArray<{ id?: number; name?: string }>,
  results: ReadonlyArray<{ status?: string; assignedPhysicians?: ReadonlyArray<{ id?: number; name?: string }> }>,
): { resultPhysicians: PhysicianSummary[]; archivedOnlyPhysicians: PhysicianSummary[] } {
  const activeCounts = new Map<number, number>();
  const archived = new Map<number, PhysicianSummary>();
  for (const row of results) {
    for (const physician of row.assignedPhysicians ?? []) {
      if (typeof physician.id !== "number" || !physician.name) continue;
      if (row.status === "archived") {
        const entry = archived.get(physician.id) ?? { id: physician.id, name: physician.name, resultCount: 0 };
        entry.resultCount += 1;
        archived.set(physician.id, entry);
      } else {
        activeCounts.set(physician.id, (activeCounts.get(physician.id) ?? 0) + 1);
      }
    }
  }
  const resultPhysicians = assigned
    .filter((p): p is { id: number; name: string } => typeof p.id === "number" && typeof p.name === "string")
    .map((p) => ({ id: p.id, name: p.name, resultCount: activeCounts.get(p.id) ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const activeIds = new Set(resultPhysicians.map((p) => p.id));
  const archivedOnlyPhysicians = [...archived.values()]
    .filter((p) => !activeIds.has(p.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { resultPhysicians, archivedOnlyPhysicians };
}

/** Initials for a physician avatar; ignores a leading "Dr." and punctuation. */
export function physicianInitials(name: string): string {
  const parts = name
    .replace(/^\s*dr\.?(\s+|$)/i, "")
    .split(/[\s,]+/)
    .map((part) => part.replace(/[^A-Za-z]/g, ""))
    .filter(Boolean);
  const initials = parts
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
  return initials || "DR";
}

/** Distinct names for stacked/wrapping directory cells (already deduped by API id). */
export function assignedPhysicianDisplayNames(
  physicians: StaffPatientRow["assignedPhysicians"],
): string[] {
  if (!physicians?.length) return [];
  return physicians.map((p) => p.name);
}

export function ageFromDob(dob?: string | null): number | null {
  if (!dob) return null;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) age -= 1;
  return Math.max(0, age);
}

const AVATAR_TONES = [
  "bg-[#D6EAF8] text-[#1A5276]",
  "bg-[#D5F5E3] text-[#196F3D]",
  "bg-[#F5D6DE] text-[#922B21]",
  "bg-[#FCF3CF] text-[#7D6608]",
  "bg-[#E8DAEF] text-[#6C3483]",
  "bg-[#D6F5EE] text-[#0E6655]",
];

export function avatarToneForName(name: string) {
  const sum = name.split("").reduce((total, char) => total + char.charCodeAt(0), 0);
  return AVATAR_TONES[sum % AVATAR_TONES.length]!;
}
