import { schedulerAppointmentsRepo, type SchedulerDeskAppointment } from "@workspace/db";
import {
  getResultServeWindow,
  loadServedAppointmentKeys,
  servedAppointmentKey,
} from "./appointment-serve";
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
 * A Get Result booking stops being "today's work" once the desk has handed the
 * result over, so served rows leave the live queue and only appear in history.
 * Non-Get-Result rows are never filtered: the Portal records no serve for them.
 */
async function withoutServedAppointments(
  rows: SchedulerDeskAppointment[],
  now: Date,
): Promise<SchedulerDeskAppointment[]> {
  const getResults = rows.filter((row) => row.purpose === "get_result");
  if (getResults.length === 0) return rows;

  const window = getResultServeWindow(now);
  const served = await loadServedAppointmentKeys(window.fromDate, window.toDate);
  if (served.size === 0) return rows;

  return rows.filter(
    (row) =>
      row.purpose !== "get_result" || !served.has(servedAppointmentKey(row.kind, row.id)),
  );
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

  const visible = await withoutServedAppointments(result.rows, now);

  return {
    status: "ok",
    date,
    department: departmentName,
    appointments: visible.map(toDeskAppointmentView),
  };
}
