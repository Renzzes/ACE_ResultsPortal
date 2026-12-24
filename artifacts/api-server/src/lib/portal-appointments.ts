import {
  notificationsRepo,
  EXCLUDED_APPOINTMENT_STATUSES,
  type SchedulerAppointmentRow,
} from "@workspace/db";
import { logger } from "./logger";

export const HOSPITAL_TIME_ZONE = "Asia/Manila";

export type PortalAppointmentView = {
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

export type PortalAppointmentsPayload = {
  status: "ok" | "unavailable" | "unconfigured";
  today: PortalAppointmentView[];
  next: PortalAppointmentView | null;
  message?: string;
};

/** Hospital-local calendar date (YYYY-MM-DD) in Asia/Manila. */
export function hospitalTodayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: HOSPITAL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function formatPortalAppointment(row: SchedulerAppointmentRow): PortalAppointmentView {
  return {
    id: row.id,
    reference: row.appointmentReference,
    date: row.appointmentDate,
    time: row.appointmentTime,
    status: row.status,
    doctorName: row.doctorName?.trim() ? row.doctorName.trim() : null,
    departmentName: row.departmentName?.trim() ? row.departmentName.trim() : null,
    specialtyName: row.specialtyName?.trim() ? row.specialtyName.trim() : null,
    reasonForVisit: row.reasonForVisit,
  };
}

export function buildPortalAppointmentsPayload(
  result:
    | { ok: true; today: SchedulerAppointmentRow[]; next: SchedulerAppointmentRow | null }
    | { ok: false; reason: "unconfigured" | "unavailable" },
): PortalAppointmentsPayload {
  if (!result.ok) {
    if (result.reason === "unconfigured") {
      return {
        status: "unconfigured",
        today: [],
        next: null,
        message: "Appointment information is temporarily unavailable.",
      };
    }
    return {
      status: "unavailable",
      today: [],
      next: null,
      message: "Appointment information is temporarily unavailable.",
    };
  }

  return {
    status: "ok",
    today: result.today.map(formatPortalAppointment),
    next: result.next ? formatPortalAppointment(result.next) : null,
  };
}

export { EXCLUDED_APPOINTMENT_STATUSES };

/** Bell entries for appointment changes share one type; the status lives in entity_key. */
export const PORTAL_APPOINTMENT_NOTIFICATION_TYPE = "appointment_update";

/**
 * ShanScheduler keeps the appointment history of a patient for 13 months, so without a freshness gate
 * the first read after this ships would write a notification for every old confirmation and cancellation.
 */
const NOTIFICATION_FRESHNESS_MS = 3 * 86_400_000;

/** Neutral wording: the portal cannot tell a clinic cancellation from a patient self-cancel. */
const NOTIFICATION_COPY: Record<
  string,
  { title: string; body: (row: SchedulerAppointmentRow) => string }
> = {
  pending: {
    title: "Appointment request received",
    body: (row) =>
      `Your request ${row.appointmentReference} for ${formatAppointmentDay(row)} is with the clinic for confirmation.`,
  },
  confirmed: {
    title: "Appointment confirmed",
    body: (row) =>
      `Your appointment ${row.appointmentReference} with Dr ${formatAppointmentDoctor(row)} on ${formatAppointmentDay(row)}${formatAppointmentTime(row)} is confirmed.`,
  },
  cancelled: {
    title: "Appointment cancelled",
    body: (row) =>
      `Appointment ${row.appointmentReference} with Dr ${formatAppointmentDoctor(row)} on ${formatAppointmentDay(row)} is cancelled. Call the clinic to book again.`,
  },
};

function formatAppointmentDoctor(row: SchedulerAppointmentRow): string {
  return row.doctorName?.trim() ? row.doctorName.trim() : row.specialtyName?.trim() || "the clinic";
}

function formatAppointmentDay(row: SchedulerAppointmentRow): string {
  const iso = row.appointmentDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "the selected date";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: HOSPITAL_TIME_ZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(`${iso}T00:00:00Z`));
}

function formatAppointmentTime(row: SchedulerAppointmentRow): string {
  return row.appointmentTime ? ` at ${row.appointmentTime}` : ", at a time the clinic will advise";
}

/**
 * Turns the appointment rows the portal just read into bell entries. ShanScheduler owns the status, so
 * a patient's confirmation only becomes known here, on the read path; entity_key (reference + status)
 * makes it exactly one notification per real change. Failures never affect the appointment itself.
 */
export async function syncAppointmentNotifications(
  recipientUserId: number,
  rows: readonly SchedulerAppointmentRow[],
): Promise<number> {
  let created = 0;
  for (const row of rows) {
    const status = row.status.trim().toLowerCase();
    const copy = NOTIFICATION_COPY[status];
    if (!copy) continue;
    if (row.updatedAt) {
      const changedAt = Date.parse(row.updatedAt);
      if (Number.isFinite(changedAt) && Date.now() - changedAt > NOTIFICATION_FRESHNESS_MS) continue;
    }
    try {
      created += await notificationsRepo.insertNotificationsDeduped([recipientUserId], {
        type: PORTAL_APPOINTMENT_NOTIFICATION_TYPE,
        title: copy.title,
        body: copy.body(row).slice(0, 1_000),
        entityType: "appointment",
        entityKey: `${row.appointmentReference}:${status}`.slice(0, 128),
        priority: "important",
      });
    } catch (err) {
      logger.warn(
        { err, appointmentReference: row.appointmentReference },
        "portal_appointment_notification_failed",
      );
    }
  }
  return created;
}
