import { customFetch } from "@workspace/api-client-react";
import { ACCESS_TOKEN_KEY } from "@/lib/workflow-stability";

export type StaffDeskResult = {
  id: number;
  patientId: number;
  category: string;
  originalFileName: string;
  status: string;
  uploadedAt: string;
  patientHisId: string;
  patientName: string;
};

export type StaffDeskPatient = {
  id: number;
  patientHisId: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  dateOfBirth: string;
  createdAt: string;
  resultCount: number;
};

export type StaffDeskReview = {
  id: number;
  resultId: number;
  physicianId: number;
  physicianName: string;
  comment: string | null;
  reviewedAt: string;
  patientId: number;
  patientHisId: string;
  patientName: string;
  category: string;
  originalFileName: string;
};

export type StaffDeskOverview = {
  pendingLabel: string;
  stats: {
    totalPatients: number;
    totalPhysicians: number;
    totalPending: number;
    totalReleased: number;
    totalArchived: number;
    uploadsToday: number;
    reviewedToday: number;
    totalResults: number;
  };
  activity7d: Array<{ date: string; label: string; count: number }>;
  statusBreakdown: Array<{ status: string; count: number }>;
  categoryBreakdown: Array<{ category: string; count: number }>;
  recentPatients: StaffDeskPatient[];
  recentResults: StaffDeskResult[];
  pendingResults: StaffDeskResult[];
  recentReviews: StaffDeskReview[];
  canViewAudit: boolean;
  recentActivity: Array<{
    id: number;
    action: string;
    userId?: number | null;
    userName?: string | null;
    patientHisId?: string | null;
    resultId?: number | null;
    details?: string | null;
    createdAt: string;
  }>;
};

export function fetchStaffDeskOverview() {
  return customFetch<StaffDeskOverview>("/api/dashboard/staff-desk");
}

export type StaffDeskAppointment = {
  id: string;
  kind: "exam" | "clinic";
  priorityNumber: string;
  purpose: string | null;
  stage: "scheduled" | "in_progress" | "completed";
  status: string;
  patientName: string;
  patientId: string | null;
  service: string | null;
  department: string | null;
  time: string | null;
};

export type StaffDeskAppointmentsPayload = {
  status: "ok" | "unavailable" | "unconfigured";
  date: string;
  department: string | null;
  appointments: StaffDeskAppointment[];
  message?: string;
};

/** Read-only ShanScheduler queue for the signed-in staff member's department. */
export function fetchStaffDeskAppointments() {
  return customFetch<StaffDeskAppointmentsPayload>("/api/dashboard/appointments");
}

export type StaffGetResultAppointmentStatus = "scheduled" | "for_release" | "released";

export type StaffGetResultAppointment = {
  key: string;
  appointmentReference: string;
  patientName: string;
  patientId: string | null;
  requestType: string;
  department: string | null;
  dateReleased: string | null;
  appointmentDate: string | null;
  status: StaffGetResultAppointmentStatus;
  resultId: number | null;
  servedBy: string | null;
};

export type StaffGetResultAppointmentsPayload = {
  status: "ok" | "unavailable" | "unconfigured";
  from: string;
  to: string;
  page: number;
  pageSize: number;
  total: number;
  rows: StaffGetResultAppointment[];
  message?: string;
};

export type StaffGetResultAppointmentsQuery = {
  from?: string;
  to?: string;
  search?: string;
  requestType?: string;
  status?: string;
  page?: number;
  pageSize?: number;
};

function getResultAppointmentsUrl(
  query: StaffGetResultAppointmentsQuery,
  format?: "csv",
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "" || value === "all") continue;
    params.set(key, String(value));
  }
  if (format) params.set("format", format);
  const qs = params.toString();
  return `/api/dashboard/appointments/get-result${qs ? `?${qs}` : ""}`;
}

/** Every Get Result booking in range, annotated with the desk's release state. */
export function fetchStaffGetResultAppointments(query: StaffGetResultAppointmentsQuery) {
  return customFetch<StaffGetResultAppointmentsPayload>(getResultAppointmentsUrl(query));
}

/** Whole filtered range as a CSV file — never the current page only. */
export async function downloadGetResultAppointmentsCsv(
  query: StaffGetResultAppointmentsQuery,
): Promise<boolean> {
  const token = sessionStorage.getItem(ACCESS_TOKEN_KEY) ?? "";
  const response = await fetch(getResultAppointmentsUrl(query, "csv"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: "include",
  });
  if (!response.ok) return false;
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `get-result-appointments-${query.to ?? ""}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return true;
}
