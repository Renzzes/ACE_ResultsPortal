import { schedulerAppointmentsRepo, type SchedulerDeskAppointment } from "@workspace/db";
import { hospitalTodayIso } from "./portal-appointments";

export type DeskAppointmentStage = "scheduled" | "in_progress" | "completed";

export type DeskAppointmentView = {
  id: string;
  kind: "exam" | "clinic";
  priorityNumber: string;
  purpose: string | null;
  stage: DeskAppointmentStage;
  status: string;
  patientName: string;
  patientId: string | null;
  service: string | null;
  department: string | null;
  time: string | null;
};

export type DeskAppointmentsPayload = {
  status: "ok" | "unavailable" | "unconfigured";
  date: string;
  department: string | null;
  appointments: DeskAppointmentView[];
  message?: string;
};

const UNAVAILABLE_MESSAGE = "Appointment schedule is temporarily unavailable.";

export function deskAppointmentStage(status: string): DeskAppointmentStage {
  const normalized = status.trim().toLowerCase();
  if (normalized === "completed") return "completed";
  if (normalized === "in_progress" || normalized === "in progress") return "in_progress";
  return "scheduled";
}

export function toDeskAppointmentView(row: SchedulerDeskAppointment): DeskAppointmentView {
  return {
    id: row.id,
    kind: row.kind,
    priorityNumber: row.priorityNumber,
    purpose: row.purpose,
    stage: deskAppointmentStage(row.status),
    status: row.status,
    patientName: row.patientName,
    patientId: row.patientHisId,
    service: row.serviceName,
    department: row.departmentName,
    time: row.appointmentTime,
  };
}

/**
 * Read-only staff desk queue. departmentName null means every department
 * and is only reachable by global (super_admin) staff.
 */
export async function buildDeskAppointmentsPayload(
  departmentName: string | null,
  now = new Date(),
): Promise<DeskAppointmentsPayload> {
  const date = hospitalTodayIso(now);
  const result = await schedulerAppointmentsRepo.findDeskAppointments({ departmentName, date });

  if (!result.ok) {
    return {
      status: result.reason === "unconfigured" ? "unconfigured" : "unavailable",
      date,
      department: departmentName,
      appointments: [],
      message: UNAVAILABLE_MESSAGE,
    };
  }

  return {
    status: "ok",
    date,
    department: departmentName,
    appointments: result.rows.map(toDeskAppointmentView),
  };
}
