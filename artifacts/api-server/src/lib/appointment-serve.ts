import type { Request } from "express";
import {
  appointmentServesRepo,
  schedulerAppointmentsRepo,
  type AppointmentServeAction,
  type AppointmentServeRow,
  type Patient,
} from "@workspace/db";
import { clientIp } from "./client-ip";
import { logger } from "./logger";
import { hospitalTodayIso } from "./portal-appointments";

/**
 * A Get Result booking can be served a few days after it was booked, so the
 * desk queue and the serve lookup both work over a hospital-date window.
 */
const GET_RESULT_LOOKBACK_DAYS = 6;

export type GetResultServeOutcome =
  | { served: false }
  | { served: true; appointmentReference: string; appointmentId: string };

export function servedAppointmentKey(kind: string, appointmentId: string): string {
  return `${kind}:${appointmentId}`;
}

export function shiftHospitalDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return isoDate;
  const shifted = new Date(Date.UTC(year, month - 1, day));
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

/** Hospital-date window covering today's desk queue and recently booked Get Result rows. */
export function getResultServeWindow(now = new Date()): { fromDate: string; toDate: string } {
  const toDate = hospitalTodayIso(now);
  return { fromDate: shiftHospitalDate(toDate, -GET_RESULT_LOOKBACK_DAYS), toDate };
}

/**
 * Handovers recorded in a window. Fails open: if the serve table is missing or the
 * query fails the caller gets an empty list, which leaves every appointment on the
 * desk — the pre-migration behaviour.
 */
export async function loadAppointmentServeRecords(
  fromDate: string,
  toDate: string,
  departmentCode: string | null = null,
): Promise<AppointmentServeRow[]> {
  try {
    return await appointmentServesRepo.listAppointmentServeRecords({
      fromDate,
      toDate,
      departmentCode,
    });
  } catch (err) {
    logger.warn({ err }, "Get Result serve records unavailable; falling back to unserved queue");
    return [];
  }
}

export async function loadServedAppointmentKeys(
  fromDate: string,
  toDate: string,
): Promise<Set<string>> {
  const records = await loadAppointmentServeRecords(fromDate, toDate);
  return new Set(records.map((row) => servedAppointmentKey(row.appointmentKind, row.appointmentId)));
}

function portalPatientName(patient: Patient): string {
  const last = patient.lastName.trim().toUpperCase();
  const given = [patient.firstName, patient.middleName]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
    .join(" ")
    .toUpperCase();
  if (last && given) return `${last}, ${given}`;
  return [last, given].filter(Boolean).join(" ").trim();
}

/**
 * Attach a Get Result appointment to a result handover: the oldest open GR-
 * booking for that patient that has not been served yet.
 *
 * ShanScheduler owns the appointment and is never written here — the Portal only
 * records its own delivery. The two sides are matched in Node because
 * ACEPortal_Reader holds SELECT rights on ShanScheduler alone, so no cross-
 * database join exists. Best-effort: any failure leaves the print/download
 * itself untouched and only skips the history row.
 */
export async function recordGetResultServe(params: {
  req: Request;
  resultId: number;
  category: string;
  patient: Patient | null | undefined;
  action: AppointmentServeAction;
  now?: Date;
}): Promise<GetResultServeOutcome> {
  const hisId = params.patient?.patientHisId?.trim();
  if (!params.patient || !hisId) return { served: false };

  try {
    const window = getResultServeWindow(params.now);
    const lookup = await schedulerAppointmentsRepo.findGetResultAppointments({
      patientHisId: hisId,
      ...window,
    });
    if (!lookup.ok || lookup.rows.length === 0) return { served: false };

    const served = await loadServedAppointmentKeys(window.fromDate, window.toDate);
    const open = lookup.rows
      .filter((row) => !served.has(servedAppointmentKey("exam", row.id)))
      .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
    const appointment = open[0];
    if (!appointment) return { served: false };

    const user = params.req.user;
    const inserted = await appointmentServesRepo.recordAppointmentServe({
      appointmentKind: "exam",
      appointmentId: appointment.id,
      appointmentReference: appointment.appointmentReference,
      patientHisId: appointment.patientHisId ?? hisId,
      patientName: appointment.patientName || portalPatientName(params.patient),
      requestType: params.category,
      resultId: params.resultId,
      departmentCode: user?.role ?? null,
      servedByUserId: user?.userId ?? null,
      servedByName: user?.username ?? null,
      action: params.action,
      ipAddress: clientIp(params.req),
    });
    if (!inserted) return { served: false };

    return {
      served: true,
      appointmentReference: appointment.appointmentReference,
      appointmentId: appointment.id,
    };
  } catch (err) {
    logger.warn({ err, resultId: params.resultId }, "Get Result appointment serve record failed");
    return { served: false };
  }
}
