import { customFetch } from "@workspace/api-client-react";

export type AdminMonitorSnapshot = {
  openSessions: number;
  pendingWork: number;
  uploadsToday: number;
  sessions: Array<{
    id: string;
    name: string;
    role: string;
    username: string;
    status: "active" | "idle";
    started: string;
    detail: string;
  }>;
  alerts: Array<{
    id: string;
    level: "ok" | "warn" | "info";
    title: string;
    body: string;
    time: string;
    href?: string;
  }>;
  activity: Array<{
    id: number;
    action: string;
    userName?: string | null;
    details?: string | null;
    createdAt: string;
  }>;
};

export type AdminNotificationItem = {
  id: string;
  title: string;
  body: string;
  href: string;
  createdAt: string;
  unread: boolean;
};

export type Department = {
  id: number;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  resultScope: "all" | "laboratory" | "radiology" | "other";
  createdAt: string;
  updatedAt: string;
};

export type RolePermissionRow = {
  role: string;
  users: boolean;
  patients: boolean;
  results: boolean;
  upload_results: boolean;
  audit: boolean;
  archive: boolean;
  settings: boolean;
};

export type RolePermissionsMatrix = {
  source: "database" | "file" | "defaults";
  editable: boolean;
  rows: RolePermissionRow[];
  message: string | null;
};

export type AdminPatientAccountRow = {
  id: number;
  patientHisId: string;
  firstName: string;
  lastName: string;
  middleName?: string | null;
  email?: string | null;
  mobileNumber?: string | null;
  createdAt: string;
  resultCount?: number;
  accessCodeRequestedAt?: string | null;
  dateOfBirth?: string | null;
  portalActive?: boolean;
};

export function fetchAdminPatientAccounts(params?: {
  search?: string;
  page?: number;
  limit?: number;
}) {
  const query = new URLSearchParams();
  if (params?.search) query.set("search", params.search);
  if (params?.page != null) query.set("page", String(params.page));
  if (params?.limit != null) query.set("limit", String(params.limit));
  const qs = query.toString();
  return customFetch<{
    data: AdminPatientAccountRow[];
    total: number;
    page: number;
    limit: number;
  }>(`/api/admin/patient-accounts${qs ? `?${qs}` : ""}`);
}

export function fetchAdminMonitor() {
  return customFetch<AdminMonitorSnapshot>("/api/admin/monitor");
}

export function fetchAdminNotifications() {
  return customFetch<{ data: AdminNotificationItem[] }>("/api/admin/notifications");
}

export type PortalSettings = { installed: boolean; patientMessagesEnabled: boolean };

export function fetchPortalSettings() {
  return customFetch<PortalSettings>("/api/admin/portal-settings");
}

export function savePortalSettings(patientMessagesEnabled: boolean) {
  return customFetch<PortalSettings>("/api/admin/portal-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patientMessagesEnabled }),
  });
}

export function fetchRolePermissions() {
  return customFetch<RolePermissionsMatrix>("/api/admin/role-permissions");
}

export function saveRolePermissions(rows: RolePermissionRow[]) {
  return customFetch<RolePermissionsMatrix>("/api/admin/role-permissions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows }),
  });
}

export type SupportRequestRow = {
  id: number;
  category: "temporary_password" | "diagnostic_access_code";
  patientHisId: string;
  lastName: string;
  contactEmail?: string | null;
  details?: string | null;
  status: "pending" | "processing" | "completed" | "rejected";
  matchedPatientId?: number | null;
  processedById?: number | null;
  processedAt?: string | null;
  adminNotes?: string | null;
  createdAt: string;
  updatedAt: string;
};

export function fetchAdminSupportRequests(params?: {
  status?: string;
  page?: number;
  limit?: number;
}) {
  const query = new URLSearchParams();
  if (params?.status) query.set("status", params.status);
  if (params?.page != null) query.set("page", String(params.page));
  if (params?.limit != null) query.set("limit", String(params.limit));
  const qs = query.toString();
  return customFetch<{
    data: SupportRequestRow[];
    total: number;
    page: number;
    limit: number;
  }>(`/api/admin/support-requests${qs ? `?${qs}` : ""}`);
}

export function processAdminSupportRequest(
  id: number,
  body: { action: "fulfill" | "reject"; adminNotes?: string },
) {
  return customFetch<{
    request: SupportRequestRow;
    message?: string;
    emailAccepted?: boolean;
    temporaryPassword?: string;
    accessCode?: string;
    passwordReset?: boolean;
    accessCodeIssued?: boolean;
    emailedToMasked?: string | null;
  }>(`/api/admin/support-requests/${id}/process`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function fetchActiveDepartments() {
  return customFetch<{ data: Department[] }>("/api/departments");
}

export type PatientDeleteRow = {
  patientId: number;
  patientHisId: string;
  status: "deleted" | "skipped" | "failed";
  reason?: string;
  counts?: Record<string, number>;
};

export type PatientDeleteResponse = {
  deleted: PatientDeleteRow[];
  skipped: PatientDeleteRow[];
  failed: PatientDeleteRow[];
};

function deletePatientsOnPath(path: string, patientIds: number[]) {
  return customFetch<PatientDeleteResponse>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patientIds, confirm: "CONFIRM" }),
  });
}

/** Removes portal logins only. dbo.patients and clinical records stay. */
export function deletePatientAccounts(patientIds: number[]) {
  return deletePatientsOnPath("/api/patients/delete-accounts", patientIds);
}

/** Irreversible: removes the patient row, results, files, notes and ID evidence too. */
export function deletePatientRecords(patientIds: number[]) {
  return deletePatientsOnPath("/api/patients/delete-records", patientIds);
}

export function fetchAdminDepartments() {
  return customFetch<{ data: Department[] }>("/api/admin/departments");
}

export function createDepartment(input: {
  name: string;
  code?: string;
  resultScope?: Department["resultScope"];
  sortOrder?: number;
}) {
  return customFetch<Department>("/api/admin/departments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function updateDepartment(
  id: number,
  patch: Partial<Pick<Department, "name" | "isActive" | "sortOrder" | "resultScope">>,
) {
  return customFetch<Department>(`/api/admin/departments/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export type SchedulerDoctorLink = {
  id: string;
  fullName: string;
  departmentName: string | null;
  specialtyName: string | null;
  linkedTo: { userId: number; username: string; displayName: string } | null;
};

export type SchedulerDoctorSearchResponse = {
  status: "ok" | "unconfigured" | "unavailable";
  query: string;
  doctors: SchedulerDoctorLink[];
  truncated: boolean;
  message?: string;
};

/** Read-only ShanScheduler doctor directory. `q` searches name or ID. */
export function searchSchedulerDoctors(q: string) {
  const params = new URLSearchParams({ q });
  return customFetch<SchedulerDoctorSearchResponse>(
    `/api/admin/scheduler-doctors?${params.toString()}`,
  );
}

/** Resolve one stored ShanScheduler doctor ID back to its current name. */
export function lookupSchedulerDoctor(id: string) {
  const params = new URLSearchParams({ id });
  return customFetch<SchedulerDoctorSearchResponse>(
    `/api/admin/scheduler-doctors?${params.toString()}`,
  );
}

export type HospitalDoctorLink = {
  datacenterId: number;
  fullName: string;
  firstName: string;
  lastName: string;
  voucherCount: number;
  lastVoucherDate: string | null;
  linkedTo: { userId: number; username: string; displayName: string } | null;
};

export type HospitalDoctorSearchResponse = {
  status: "ok" | "unconfigured" | "unavailable";
  query: string;
  doctors: HospitalDoctorLink[];
  truncated: boolean;
  message?: string;
};

/** Read-only LiveDB_ACE physician directory. `q` searches the hospital name. */
export function searchHospitalDoctors(q: string) {
  const params = new URLSearchParams({ q });
  return customFetch<HospitalDoctorSearchResponse>(
    `/api/admin/his-doctors?${params.toString()}`,
  );
}

/** Resolve one stored FK_psDatacenter back to its current hospital name. */
export function lookupHospitalDoctor(id: number | string) {
  const params = new URLSearchParams({ id: String(id) });
  return customFetch<HospitalDoctorSearchResponse>(
    `/api/admin/his-doctors?${params.toString()}`,
  );
}

/** Curated "Our Doctors" directory: profile, specialty and an optional description. */
export type OurDoctorItem = {
  id: number;
  fullName: string;
  specialty: string;
  description: string | null;
  photoDataUrl: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export function fetchAdminOurDoctors() {
  return customFetch<{ data: OurDoctorItem[] }>("/api/admin/our-doctors");
}

export function createAdminOurDoctor(input: {
  fullName: string;
  specialty: string;
  description?: string | null;
  photoDataUrl?: string | null;
  isActive?: boolean;
}) {
  return customFetch<OurDoctorItem>("/api/admin/our-doctors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function updateAdminOurDoctor(
  id: number,
  patch: Partial<
    Pick<OurDoctorItem, "fullName" | "specialty" | "description" | "photoDataUrl" | "isActive">
  >,
) {
  return customFetch<OurDoctorItem>(`/api/admin/our-doctors/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function deleteAdminOurDoctor(id: number) {
  return customFetch<{ deleted: boolean }>(`/api/admin/our-doctors/${id}`, {
    method: "DELETE",
  });
}

export function fetchPortalDoctors() {
  return customFetch<{ data: OurDoctorItem[] }>("/api/portal/doctors");
}

/** Admin-managed "Promotions and Updates" slides (dbo.promotions, migration 036). */
export type PromotionItem = {
  id: number;
  title: string;
  imageDataUrl: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export function fetchAdminPromotions() {
  return customFetch<{ data: PromotionItem[] }>("/api/admin/promotions");
}

export function createAdminPromotion(input: {
  title: string;
  imageDataUrl: string;
  isActive?: boolean;
  sortOrder?: number;
}) {
  return customFetch<PromotionItem>("/api/admin/promotions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function updateAdminPromotion(
  id: number,
  patch: Partial<Pick<PromotionItem, "title" | "imageDataUrl" | "isActive" | "sortOrder">>,
) {
  return customFetch<PromotionItem>(`/api/admin/promotions/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function deleteAdminPromotion(id: number) {
  return customFetch<{ deleted: boolean }>(`/api/admin/promotions/${id}`, { method: "DELETE" });
}

export function fetchPortalPromotions() {
  return customFetch<{ data: PromotionItem[] }>("/api/portal/promotions");
}

/** Admin-managed FAQ entries (dbo.faqs, migration 037). */
export type FaqItem = {
  id: number;
  question: string;
  answer: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export function fetchAdminFaqs() {
  return customFetch<{ data: FaqItem[] }>("/api/admin/faqs");
}

export function createAdminFaq(input: {
  question: string;
  answer: string;
  isActive?: boolean;
  sortOrder?: number;
}) {
  return customFetch<FaqItem>("/api/admin/faqs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function updateAdminFaq(
  id: number,
  patch: Partial<Pick<FaqItem, "question" | "answer" | "isActive" | "sortOrder">>,
) {
  return customFetch<FaqItem>(`/api/admin/faqs/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function deleteAdminFaq(id: number) {
  return customFetch<{ deleted: boolean }>(`/api/admin/faqs/${id}`, { method: "DELETE" });
}

export function fetchPortalFaqs() {
  return customFetch<{ data: FaqItem[] }>("/api/portal/faqs");
}

export type PortalAppointment = {
  id: string;
  reference: string;
  date: string;
  time: string | null;
  status: string;
  doctorName: string | null;
  departmentName: string | null;
  specialtyName: string | null;
  reasonForVisit: string;
};

export type PortalAppointmentLists = {
  status: "ok" | "unavailable" | "unconfigured";
  bookingEnabled: boolean;
  upcoming: PortalAppointment[];
  past: PortalAppointment[];
  cancelled: PortalAppointment[];
  message?: string;
  /** Bell entries this read found new, so the client can refresh the notification list at once. */
  notified?: number;
};

export function fetchPortalAppointments() {
  return customFetch<PortalAppointmentLists>("/api/portal/appointments");
}

/** Doctors as ShanScheduler knows them — a booking must reference one of these ids. */
export function fetchPortalBookingDoctors(query: string) {
  return customFetch<{ status: string; data: SchedulerDoctorOption[]; truncated: boolean }>(
    `/api/portal/appointments/doctors?q=${encodeURIComponent(query)}`,
  );
}

export type SchedulerDoctorOption = {
  id: string;
  fullName: string;
  departmentName: string | null;
  specialtyName: string | null;
};

export function fetchPortalBookingDates(doctorId: string, days = 21) {
  return customFetch<{ status: string; offDuty: boolean; dates: BookableDate[] }>(
    `/api/portal/appointments/availability?doctorId=${encodeURIComponent(doctorId)}&days=${days}`,
  );
}

export type BookableDate = {
  date: string;
  bookable: boolean;
  hasClinic: boolean;
  blocked: boolean;
};

export function createPortalAppointment(input: { doctorId: string; date: string; reasonForVisit: string }) {
  return customFetch<{ message: string; reference: string }>("/api/portal/appointments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/** The reason is required: it is the only thing the clinic sees about why the visit was dropped. */
export function cancelPortalAppointment(reference: string, reason: string) {
  return customFetch<{ message: string }>("/api/portal/appointments/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reference, reason }),
  });
}
