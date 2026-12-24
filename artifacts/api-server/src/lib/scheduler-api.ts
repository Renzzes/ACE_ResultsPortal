/**
 * ShanScheduler HTTP client — the Portal's only booking write path.
 *
 * ShanScheduler owns dbo.Appointments. The Portal never INSERTs or UPDATEs there: booking and
 * cancelling are delegated to the scheduler's own public endpoints so its transaction, reference
 * generator, validation, audit log, secretary-approval flow and confirmation email all still apply.
 */
import { logger } from "./logger";

const DEFAULT_BASE_URL = "http://127.0.0.1:3002";
const DEFAULT_TIMEOUT_MS = 8_000;
// A booking runs a HIS lookup, an availability build, a transaction and an audit insert, so it gets
// longer than the read endpoints, which the patient is waiting on inside a dialog.
const BOOKING_TIMEOUT_MS = 20_000;

export type SchedulerApiFailure =
  | "unconfigured"
  | "unreachable"
  | "rejected"
  | "conflict"
  | "identity_unmatched";

function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  return value.trim();
}

function integerEnv(name: string, fallback: number): number {
  const raw = optionalEnv(name);
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Scheduler origin, normalised without a trailing slash. Empty string means disabled. */
export function schedulerApiBaseUrl(): string {
  const raw = optionalEnv("SCHEDULER_API_BASE_URL") ?? DEFAULT_BASE_URL;
  if (!/^https?:\/\//i.test(raw)) return "";
  return raw.replace(/\/+$/, "");
}

type SchedulerCall<T> = { ok: true; data: T } | { ok: false; reason: SchedulerApiFailure; message?: string };

async function callScheduler<T>(
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number },
): Promise<SchedulerCall<T>> {
  const base = schedulerApiBaseUrl();
  if (!base) return { ok: false, reason: "unconfigured" };

  const controller = new AbortController();
  const timeout = init.timeoutMs ?? integerEnv("SCHEDULER_API_TIMEOUT_MS", DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { error?: string; code?: string })
      | null;

    if (response.ok) return { ok: true, data: (payload ?? {}) as T };
    const message = typeof payload?.error === "string" ? payload.error : undefined;
    if (response.status === 409) return { ok: false, reason: "conflict", message };
    if (response.status >= 500) return { ok: false, reason: "unreachable", message };
    return { ok: false, reason: "rejected", message };
  } catch (err) {
    logger.warn({ err, path }, "scheduler_api_request_failed");
    return { ok: false, reason: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

export type BookableDate = {
  date: string;
  bookable: boolean;
  hasClinic: boolean;
  blocked: boolean;
};

/** Dates the clinic will accept a request for; the scheduler applies its own availability rules. */
export async function fetchBookableDates(
  doctorId: string,
  days = 21,
): Promise<SchedulerCall<{ offDuty: boolean; dates: BookableDate[] }>> {
  const result = await callScheduler<{ doctorId?: string; offDuty?: boolean; dates?: unknown }>(
    `/api/doctors/${encodeURIComponent(doctorId)}/bookable-dates?days=${Math.min(Math.max(days, 1), 60)}`,
    { method: "GET" },
  );
  if (!result.ok) return result;
  const dates = Array.isArray(result.data.dates)
    ? (result.data.dates as Array<Record<string, unknown>>)
        .filter((row) => typeof row.date === "string")
        .map((row) => ({
          date: String(row.date),
          bookable: row.bookable === true,
          hasClinic: row.hasClinic === true,
          blocked: row.blocked === true,
        }))
    : [];
  return { ok: true, data: { offDuty: result.data.offDuty === true, dates } };
}

/**
 * The scheduler only accepts a PatientHisId it minted itself (HMAC proof from its HIS lookup), so the
 * Portal walks that same public flow: search the patient's name, select the candidate whose HIS id
 * matches the portal account, then book with the returned token.
 */
async function resolveHisVerificationToken(
  identity: HISIdentity,
): Promise<SchedulerCall<string>> {
  const candidates = await searchCandidates(identity);
  if (!candidates.ok) return candidates;
  const candidateToken = candidates.data;
  if (!candidateToken) return { ok: false, reason: "identity_unmatched" };

  const selected = await callScheduler<{ success?: boolean; verificationToken?: string }>(
    "/api/his/patients/select",
    { method: "POST", body: { candidateToken } },
  );
  if (!selected.ok) return selected;
  const token = selected.data.verificationToken;
  if (typeof token !== "string" || !token) {
    return { ok: false, reason: "identity_unmatched" };
  }
  return { ok: true, data: token };
}

type HISIdentity = {
  patientHisId: string;
  firstName: string;
  lastName: string;
};

async function searchCandidates(identity: HISIdentity): Promise<SchedulerCall<string | null>> {
  // Name search is the only public lookup; the patient's own HIS id decides which candidate is used.
  const queries = [
    `${identity.lastName} ${identity.firstName}`.trim(),
    identity.lastName.trim(),
    identity.firstName.trim(),
  ].filter((value, index, all) => value.length >= 3 && all.indexOf(value) === index);

  for (const query of queries) {
    const found = await callScheduler<{ patients?: Array<Record<string, unknown>> }>(
      `/api/his/patients/search?q=${encodeURIComponent(query)}`,
      { method: "GET" },
    );
    if (!found.ok) {
      // An unusable query shape is ours to fix, so try the next one; anything else stops here.
      if (found.reason === "rejected") continue;
      return { ok: false, reason: found.reason, message: found.message };
    }
    const rows = Array.isArray(found.data.patients) ? found.data.patients : [];
    const match = rows.find(
      (row) => String(row.patientIdDisplay ?? "").trim() === identity.patientHisId,
    );
    const token = match?.candidateToken;
    if (typeof token === "string" && token) return { ok: true, data: token };
  }
  return { ok: true, data: null };
}

export type SchedulerBookingInput = {
  doctorId: string;
  date: string;
  firstName: string;
  middleName: string | null;
  lastName: string;
  contactNumber: string;
  email: string;
  reasonForVisit: string;
  patientHisId: string;
};

export type SchedulerBookingResult =
  // An empty reference means the scheduler accepted the booking but this response did not carry the
  // reference, so the caller has to confirm it from the patient's own appointment rows.
  | { ok: true; reference: string; id: string }
  | { ok: false; reason: SchedulerApiFailure; message?: string };

/** ShanScheduler maps its rows to lower-case keys, so `reference` is the field that exists. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Books a date-only appointment; ShanScheduler leaves the time to the secretary on confirmation. */
export async function bookSchedulerAppointment(
  input: SchedulerBookingInput,
): Promise<SchedulerBookingResult> {
  const token = await resolveHisVerificationToken({
    patientHisId: input.patientHisId,
    firstName: input.firstName,
    lastName: input.lastName,
  });
  if (!token.ok) return token;

  const created = await callScheduler<{ success?: boolean; appointment?: Record<string, unknown> }>(
    "/api/appointments",
    {
      method: "POST",
      timeoutMs: integerEnv("SCHEDULER_BOOKING_TIMEOUT_MS", BOOKING_TIMEOUT_MS),
      body: {
        doctorId: input.doctorId,
        date: input.date,
        patientType: "returning",
        patientFirstName: input.firstName,
        patientMiddleName: input.middleName ?? undefined,
        patientLastName: input.lastName,
        patientContactNumber: input.contactNumber,
        patientEmail: input.email,
        reasonForVisit: input.reasonForVisit,
        hisVerificationToken: token.data,
      },
    },
  );
  if (!created.ok) return created;

  const appointment = created.data.appointment;
  return {
    ok: true,
    reference: textOf(appointment?.reference) || textOf(appointment?.AppointmentReference),
    id: textOf(appointment?.id) || textOf(appointment?.ID),
  };
}

/** Patient self-cancel. The reason is stored on the appointment so the secretary sees why it dropped. */
export async function cancelSchedulerAppointment(
  reference: string,
  reason: string,
): Promise<SchedulerCall<{ status?: string }>> {
  return callScheduler<{ status?: string }>("/api/appointments/cancel", {
    method: "POST",
    body: { reference, reason },
  });
}
