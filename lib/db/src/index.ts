export {
  loadRootEnv,
  findRepoRoot,
  resetRootEnvCache,
  type RootEnvLoadResult,
} from "./load-env";
export * from "./result-files";
export { initDb, closePool, getPool, withTransaction, sql } from "./pool";
export { getHisPool, closeHisPool, checkHisConnectivity } from "./his-pool";
export { getSchedulerPool, closeSchedulerPool, checkSchedulerConnectivity } from "./scheduler-pool";
export type { Transaction as DbTransaction } from "mssql";
export { loadDbConfig } from "./config";
export { loadHospitalDatabaseName, isHospitalUnavailableError } from "./hospital-config";
export { loadSchedulerDatabaseName, isSchedulerUnavailableError } from "./scheduler-config";
export * from "./types";

export * as usersRepo from "./repos/users";
export * as patientsRepo from "./repos/patients";
export * as patientSupportRequestsRepo from "./repos/patient-support-requests";
export * as patientPhysiciansRepo from "./repos/patient-physicians";
export * as patientDeletionRepo from "./repos/patient-deletion";
export type { ClinicalDeleteResult, DeletionCounts, PatientSnapshot } from "./repos/patient-deletion";
export * as patientDepartmentsRepo from "./repos/patient-departments";
export { PatientDepartmentSchemaError } from "./errors";
export type { PatientDepartmentMembership } from "./repos/patient-departments";
export * as resultPhysiciansRepo from "./repos/result-physicians";
export type { ResultPhysicianAssignment } from "./repos/result-physicians";
export * as resultReviewsRepo from "./repos/result-reviews";
export { ResultReviewSchemaError } from "./repos/result-reviews";
export type { ResultReview } from "./repos/result-reviews";
export * as prescriptionsRepo from "./repos/prescriptions";
export * as physicianNotesRepo from "./repos/physician-notes";
export * as resultAccessCodeExpiryRepo from "./repos/result-access-code-expiry";
export type { ResultAccessCodeExpiryRule } from "./repos/result-access-code-expiry";
export type { PhysicianNoteRow } from "./repos/physician-notes";
export type {
  CreatePrescriptionInput,
  CreatePrescriptionItemInput,
} from "./repos/prescriptions";
export * as resultsRepo from "./repos/results";
export * as auditLogsRepo from "./repos/audit-logs";
export * as appointmentServesRepo from "./repos/appointment-serves";
export type {
  AppointmentServeAction,
  AppointmentServeInput,
  AppointmentServeRow,
} from "./repos/appointment-serves";
export * as authSessionsRepo from "./repos/auth-sessions";
export * as identityCapturesRepo from "./repos/identity-captures";
export * as identityDocumentsRepo from "./repos/identity-documents";
export * as portalSettingsRepo from "./repos/portal-settings";
export type { PortalSettingKey } from "./repos/portal-settings";
export type {
  IdentityDocumentRow,
  IdentityDocumentSide,
  IdentityDocumentStatus,
} from "./repos/identity-documents";
export {
  IDENTITY_CAPTURE_DECLINE_REASONS,
  IDENTITY_CAPTURE_LOCATION_STATUSES,
  type IdentityCaptureLocation,
  type IdentityCaptureLocationStatus,
  type IdentityCaptureDeclineReason,
  type IdentityCaptureRow,
  type IdentityCaptureStatus,
} from "./repos/identity-captures";
export * as adminOverviewRepo from "./repos/admin-overview";
export * as portalStorageRepo from "./repos/portal-storage";
export * as rolePermissionsRepo from "./repos/role-permissions";
export * as adminOpsRepo from "./repos/admin-ops";
export * as hospitalPatientsRepo from "./repos/hospital-patients";
export * as departmentsRepo from "./repos/departments";
export * as notificationsRepo from "./repos/notifications";
export * as announcementsRepo from "./repos/announcements";
export * as messagesRepo from "./repos/messages";
export * as schedulerAppointmentsRepo from "./repos/scheduler-appointments";
export * as schedulerDoctorsRepo from "./repos/scheduler-doctors";
export * as hisDoctorsRepo from "./repos/his-doctors";
export type {
  HospitalDoctor,
  HospitalDoctorFailure,
  HospitalDoctorSearchResult,
} from "./repos/his-doctors";
export * as ourDoctorsRepo from "./repos/hospital-doctors";
export type { OurDoctor } from "./repos/hospital-doctors";
export * as promotionsRepo from "./repos/promotions";
export type { Promotion } from "./repos/promotions";
export * as faqsRepo from "./repos/faqs";
export type { Faq } from "./repos/faqs";
export * as physicianPaymentsRepo from "./repos/physician-payments";
export type {
  DoctorPaymentMonthRow,
  DoctorPaymentStatus,
  DoctorPaymentSummaryRow,
  DoctorPaymentVoucherRow,
  DoctorPaymentsPage,
  DoctorPaymentsQuery,
  DoctorPaymentsValue,
} from "./repos/physician-payments";
export type { SchedulerDoctor, SchedulerDoctorSearchResult } from "./repos/scheduler-doctors";
export {
  EXCLUDED_APPOINTMENT_STATUSES,
  GET_RESULT_PURPOSE,
  PATIENT_HIS_ID_COLUMN,
  SchedulerQueryError,
  configuredPatientHisIdColumn,
  normalizePatientHisIdForLookup,
  type SchedulerAppointmentRow,
  type SchedulerGetResultAppointment,
  type SchedulerGetResultLookupResult,
  type SchedulerPatientAppointmentsResult,
  type SchedulerDeskAppointment,
  type SchedulerDeskAppointmentsResult,
} from "./repos/scheduler-appointments";
export type { Department, DepartmentResultScope } from "./repos/departments";
export {
  seedPermissionsForDepartment,
  listRbacRoles,
} from "./repos/role-permissions";
export type {
  AdminOverviewResponse,
  AdminOverviewMetrics,
  AdminOverviewSeriesPoint,
  AdminOverviewRegistration,
  AdminOverviewPendingResult,
  AdminOverviewHealthItem,
} from "./repos/admin-overview";
export type { PortalStorageCompactSummary } from "./repos/portal-storage";
export type {
  RolePermissionRow,
  RolePermissionsMatrix,
  RolePermissionKey,
  RbacRole,
} from "./repos/role-permissions";
export {
  ROLE_PERMISSION_KEYS,
  RBAC_ROLES,
  roleHasPermission,
  ensureRolePermissionsCache,
  refreshRolePermissionsCache,
  setRolePermissionsCacheForTests,
} from "./repos/role-permissions";
export { HospitalQueryError } from "./errors";
export type {
  HospitalIdentityMatch,
  HospitalIdentityQuery,
  HospitalPatientRecord,
  HospitalHisIdentityQuery,
} from "./repos/hospital-patients";
