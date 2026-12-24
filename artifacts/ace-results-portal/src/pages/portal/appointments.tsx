import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PatientLayout } from "@/components/layout/patient-layout";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, getGetPortalOverviewQueryKey } from "@workspace/api-client-react";
import {
  cancelPortalAppointment,
  createPortalAppointment,
  fetchPortalAppointments,
  fetchPortalBookingDates,
  fetchPortalBookingDoctors,
  type PortalAppointment,
} from "@/lib/admin-api";
import {
  CalendarClock,
  CalendarDays,
  Check,
  CircleSlash,
  Clock3,
  Info,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Stethoscope,
  X,
} from "lucide-react";

const HOSPITAL_NAME = "ACE Medical Center – Cebu";
const DEFAULT_LOCATION = "Outpatient Department (OPD)";
const BOOKING_LOOKAHEAD_DAYS = 21;
/** A request the clinic has not decided on yet is worth checking often; a settled list is not. */
const APPOINTMENT_POLL_PENDING_MS = 10_000;
const APPOINTMENT_POLL_SETTLED_MS = 60_000;
/** Long enough to read the reference, short enough that it is gone before the patient scrolls. */
const TOAST_DISMISS_MS = 5_000;

type Tab = "upcoming" | "past" | "cancelled";

const TABS: { id: Tab; label: string; icon: typeof CalendarDays }[] = [
  { id: "upcoming", label: "Upcoming Appointments", icon: CalendarDays },
  { id: "past", label: "Past Appointments", icon: CalendarClock },
  { id: "cancelled", label: "Cancelled Appointments", icon: CircleSlash },
];

function parseDateParts(iso: string) {
  const local = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(local.getTime())) return { month: "—", day: "", weekday: "" };
  return {
    month: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" })
      .format(local)
      .toUpperCase(),
    day: new Intl.DateTimeFormat("en-US", { day: "2-digit", timeZone: "UTC" }).format(local),
    weekday: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(local),
  };
}

function formatLongDate(iso: string) {
  const local = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(local.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "full",
    timeZone: "UTC",
  }).format(local);
}

/** ShanScheduler stores AppointmentTime as HH:MM (or HH:MM:SS); the clinic assigns it on confirm. */
function formatTime(value: string | null) {
  if (!value) return null;
  const [hourRaw, minuteRaw] = String(value).split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw ?? "0");
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  const suffix = hour >= 12 ? "PM" : "AM";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function statusMeta(appt: PortalAppointment) {
  const status = appt.status.trim().toLowerCase();
  if (status === "pending") return { label: "Awaiting confirmation", tone: "amber" as const };
  if (status === "confirmed") return { label: "Confirmed", tone: "green" as const };
  if (status === "completed") return { label: "Completed", tone: "slate" as const };
  if (status.startsWith("no")) return { label: "Did not attend", tone: "slate" as const };
  if (status.includes("cancel")) return { label: "Cancelled", tone: "red" as const };
  return { label: appt.status, tone: "slate" as const };
}

function isPending(appt: PortalAppointment) {
  return appt.status.trim().toLowerCase() === "pending";
}

/**
 * The clinic assigns the time when it confirms, but it may confirm without one, so a confirmed visit
 * must never still advertise that its time is outstanding.
 */
function timeLabel(appt: PortalAppointment) {
  return formatTime(appt.time) ?? (isPending(appt) ? "Time to be confirmed by the clinic" : "Confirmed");
}

const TONE_CLASS = {
  green: "bg-[#E4F5EC] text-[#07864B]",
  amber: "bg-[#FDF3DF] text-[#9A6700]",
  red: "bg-[#FDE7E7] text-[#B42318]",
  slate: "bg-[#EEF2F6] text-[#4B5B70]",
};

function serviceTitle(appt: PortalAppointment) {
  const reason = appt.reasonForVisit?.trim();
  if (!reason) return "Consultation";
  return reason.length > 80 ? `${reason.slice(0, 80)}…` : reason;
}

function errorMessage(err: unknown, fallback: string) {
  if (err instanceof ApiError) {
    const payload = err.data as { error?: string } | null;
    if (payload?.error) return payload.error;
    if (err.message) return err.message;
  }
  return fallback;
}

function AppointmentCard({
  appt,
  onView,
  onCancel,
  showCancel,
}: {
  appt: PortalAppointment;
  onView: () => void;
  onCancel: () => void;
  showCancel: boolean;
}) {
  const parts = parseDateParts(appt.date);
  const meta = statusMeta(appt);

  return (
    <article className="rounded-2xl border border-[#E3EDE7] bg-white p-3.5 shadow-[0_6px_20px_rgb(21_61_43_/_0.05)] sm:p-4">
      <div className="grid gap-3.5 lg:grid-cols-[auto_minmax(0,1.15fr)_minmax(0,1fr)_auto] lg:items-center lg:gap-0">
        <div className="flex h-[92px] w-[86px] flex-shrink-0 flex-col items-center justify-center rounded-2xl bg-[#EAF6EF]">
          <span className="text-[13px] font-extrabold tracking-wide text-[#07864B]">{parts.month}</span>
          <span className="text-[30px] font-extrabold leading-none text-[#0B3D2C]">{parts.day}</span>
          <span className="mt-1 text-[12px] font-medium text-[#4B5B70]">{parts.weekday}</span>
        </div>

        <div className="min-w-0 lg:border-l lg:border-[#EDF3EF] lg:px-5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold ${TONE_CLASS[meta.tone]}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
            {meta.label}
          </span>
          <h4 className="mt-2 truncate text-[1.05rem] font-extrabold text-[#0B3D2C]">{serviceTitle(appt)}</h4>
          <p className="mt-0.5 truncate text-[13.5px] font-semibold text-[#101D3A]">
            {appt.doctorName ? `Dr. ${appt.doctorName}` : "Doctor to be assigned"}
          </p>
          <p className="mt-1.5 flex items-center gap-1.5 text-[12.5px] text-[#687A93]">
            <Stethoscope className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
            <span className="truncate">
              {appt.specialtyName ?? appt.departmentName ?? "Specialty not recorded"}
            </span>
          </p>
        </div>

        <div className="min-w-0 lg:border-l lg:border-[#EDF3EF] lg:px-5">
          <p className="flex items-start gap-2 text-[13.5px] font-semibold text-[#101D3A]">
            <Clock3 className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#07864B]" aria-hidden />
            {timeLabel(appt)}
          </p>
          <div className="mt-2 flex items-start gap-2">
            <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#07864B]" aria-hidden />
            <p className="min-w-0 text-[13px] font-semibold text-[#101D3A]">{HOSPITAL_NAME}</p>
          </div>
          <p className="mt-0.5 pl-6 text-[12.5px] text-[#687A93]">{appt.departmentName ?? DEFAULT_LOCATION}</p>
        </div>

        <div className="flex flex-row gap-2 lg:flex-col lg:border-l lg:border-[#EDF3EF] lg:pl-5">
          <Button
            type="button"
            variant="outline"
            onClick={onView}
            className="flex-1 rounded-xl border-[#DFE9E4] text-[13px] font-semibold text-[#101D3A] lg:flex-none lg:min-w-[168px]"
          >
            View Details
          </Button>
          {showCancel ? (
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              className="flex-1 rounded-xl border-[#F3C6C6] text-[13px] font-semibold text-[#B42318] hover:bg-[#FDE7E7] lg:flex-none lg:min-w-[168px]"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
              Cancel Appointment
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-[#EDF3EF] py-2.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <span className="text-[12px] font-semibold uppercase tracking-wide text-[#687A93]">{label}</span>
      <span className="text-[13.5px] font-semibold text-[#101D3A] sm:text-right">{value}</span>
    </div>
  );
}

function AppointmentDetailsDialog({
  appt,
  open,
  onOpenChange,
}: {
  appt: PortalAppointment | null;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  return (
    <Dialog open={open && appt != null} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[85vh] w-[min(94vw,34rem)] max-w-lg overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="pr-8 text-[#0B3D2C]">
            {appt ? serviceTitle(appt) : ""}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {appt ? formatLongDate(appt.date) : ""}
          </DialogDescription>
        </DialogHeader>
        {appt ? (
          <div className="rounded-2xl border border-[#E3EDE7] bg-[#F6F9F7] px-4 py-1.5">
            <DetailRow label="Reference" value={appt.reference} />
            <DetailRow label="Status" value={statusMeta(appt).label} />
            <DetailRow label="Date" value={formatLongDate(appt.date)} />
            <DetailRow label="Time" value={timeLabel(appt)} />
            <DetailRow label="Doctor" value={appt.doctorName ? `Dr. ${appt.doctorName}` : "To be assigned"} />
            <DetailRow label="Specialty" value={appt.specialtyName ?? "Not recorded"} />
            <DetailRow label="Department" value={appt.departmentName ?? DEFAULT_LOCATION} />
            <DetailRow label="Location" value={HOSPITAL_NAME} />
            <DetailRow label="Reason for visit" value={appt.reasonForVisit || "—"} />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function BookingDialog({
  open,
  onOpenChange,
  onBooked,
  hint,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onBooked: (reference: string) => void;
  hint?: string | null;
}) {
  const [query, setQuery] = useState("");
  const [doctor, setDoctor] = useState<{ id: string; fullName: string; specialtyName: string | null } | null>(
    null,
  );
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const term = query.trim();
  const doctorsQuery = useQuery({
    queryKey: ["portal-booking-doctors", term],
    queryFn: () => fetchPortalBookingDoctors(term),
    enabled: open && term.length >= 3,
    retry: false,
  });
  const doctors = doctorsQuery.data?.data ?? [];

  const datesQuery = useQuery({
    queryKey: ["portal-booking-dates", doctor?.id ?? ""],
    queryFn: () => fetchPortalBookingDates(doctor!.id, BOOKING_LOOKAHEAD_DAYS),
    enabled: open && doctor != null,
    retry: false,
  });
  const bookable = (datesQuery.data?.dates ?? []).filter((row) => row.bookable);

  const bookMutation = useMutation({
    mutationFn: () =>
      createPortalAppointment({ doctorId: doctor!.id, date, reasonForVisit: reason.trim() }),
    onSuccess: (result) => {
      setFeedback(null);
      setDoctor(null);
      setDate("");
      setReason("");
      setQuery("");
      onBooked(result.reference);
    },
    onError: (err) => setFeedback(errorMessage(err, "That appointment could not be booked.")),
  });

  const canSubmit = Boolean(doctor && date && reason.trim().length >= 3) && !bookMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ace-scroll max-h-[88vh] w-[min(94vw,38rem)] max-w-xl overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="pr-8 text-[#0B3D2C]">Book an appointment</DialogTitle>
          <DialogDescription className="text-[13px]">
            The clinic secretary confirms your request. Once confirmed, the time appears and the visit
            shows in your appointments.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {hint ? (
            <p className="rounded-xl border border-[#F3E2C7] bg-[#FDF7EA] px-3 py-2.5 text-[12.5px] font-medium text-[#9A6700]">
              {hint}
            </p>
          ) : null}
          <div>
            <label className="text-[12.5px] font-bold text-[#101D3A]" htmlFor="booking-doctor">
              Doctor
            </label>
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687A93]" />
              <Input
                id="booking-doctor"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setDoctor(null);
                  setDate("");
                }}
                placeholder="Search the doctor's name…"
                className="border-[#DFE9E4] pl-9"
                disabled={doctor != null}
              />
            </div>
            {doctor ? (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-[#CFE9DA] bg-[#F1FAF5] px-3 py-2">
                <p className="min-w-0 text-[13px] font-semibold text-[#0B3D2C]">
                  Dr. {doctor.fullName}
                  {doctor.specialtyName ? (
                    <span className="ml-1.5 font-medium text-[#4B5B70]">· {doctor.specialtyName}</span>
                  ) : null}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setDoctor(null);
                    setDate("");
                    setQuery("");
                  }}
                  className="text-[12px] font-semibold text-[#07864B] underline underline-offset-2"
                >
                  Change
                </button>
              </div>
            ) : term.length >= 3 ? (
              <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-[#E3EDE7]">
                {doctorsQuery.isLoading ? (
                  <p className="px-3 py-3 text-[13px] text-[#687A93]">Searching…</p>
                ) : doctors.length === 0 ? (
                  <p className="px-3 py-3 text-[13px] text-[#687A93]">
                    No matching doctor was found. Try another spelling.
                  </p>
                ) : (
                  doctors.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => {
                        setDoctor({ id: row.id, fullName: row.fullName, specialtyName: row.specialtyName });
                        setFeedback(null);
                      }}
                      className="flex w-full items-center justify-between gap-3 border-b border-[#EDF3EF] px-3 py-2.5 text-left last:border-b-0 hover:bg-[#F6F9F7]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-semibold text-[#101D3A]">
                          Dr. {row.fullName}
                        </span>
                        <span className="block truncate text-[12px] text-[#687A93]">
                          {row.specialtyName ?? row.departmentName ?? "—"}
                        </span>
                      </span>
                      <Plus className="h-4 w-4 flex-shrink-0 text-[#07864B]" aria-hidden />
                    </button>
                  ))
                )}
              </div>
            ) : (
              <p className="mt-1.5 text-[12px] text-[#687A93]">Type at least 3 letters of the name.</p>
            )}
          </div>

          {doctor ? (
            <div>
              <span className="text-[12.5px] font-bold text-[#101D3A]">Preferred date</span>
              {datesQuery.isLoading ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {[0, 1, 2, 3, 4].map((slot) => (
                    <div key={slot} className="h-11 w-24 animate-pulse rounded-xl bg-[#E4F5EC]" />
                  ))}
                </div>
              ) : datesQuery.data?.offDuty ? (
                <p className="mt-2 rounded-xl border border-[#F3E2C7] bg-[#FDF7EA] px-3 py-2.5 text-[12.5px] text-[#9A6700]">
                  This doctor is off duty right now. Please choose another doctor.
                </p>
              ) : bookable.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-[#DFE9E4] bg-[#F6F9F7] px-3 py-3 text-[12.5px] text-[#687A93]">
                  No clinic day is open in the next {BOOKING_LOOKAHEAD_DAYS} days. Please use Help &amp;
                  Support to arrange a visit.
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {bookable.map((row) => {
                    const parts = parseDateParts(row.date);
                    const active = date === row.date;
                    return (
                      <button
                        key={row.date}
                        type="button"
                        onClick={() => setDate(row.date)}
                        aria-pressed={active}
                        className={`w-[74px] rounded-xl border px-2 py-1.5 text-center transition ${
                          active
                            ? "border-[#07864B] bg-[#07864B] text-white"
                            : "border-[#DFE9E4] bg-white text-[#101D3A] hover:border-[#07864B]"
                        }`}
                      >
                        <span className="block text-[10.5px] font-bold uppercase tracking-wide opacity-80">
                          {parts.weekday}
                        </span>
                        <span className="block text-[16px] font-extrabold leading-tight">{parts.day}</span>
                        <span className="block text-[10.5px] font-semibold uppercase opacity-80">
                          {parts.month}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          <div>
            <label className="text-[12.5px] font-bold text-[#101D3A]" htmlFor="booking-reason">
              Reason for visit
            </label>
            <Textarea
              id="booking-reason"
              value={reason}
              maxLength={1000}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. Follow-up on my lab results"
              className="mt-1.5 min-h-[84px] border-[#DFE9E4]"
            />
          </div>

          {feedback ? (
            <p className="rounded-xl border border-[#F3C6C6] bg-[#FDE7E7] px-3 py-2.5 text-[12.5px] font-medium text-[#B42318]">
              {feedback}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" className="rounded-xl" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button
              type="button"
              className="rounded-xl bg-[#07864B] text-white hover:bg-[#06753F]"
              disabled={!canSubmit}
              onClick={() => bookMutation.mutate()}
            >
              {bookMutation.isPending ? "Sending request…" : "Request appointment"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const CANCEL_REASON_MIN_LEN = 3;
const CANCEL_REASON_MAX_LEN = 500;

function CancelSummary({ appt }: { appt: PortalAppointment }) {
  const parts = parseDateParts(appt.date);
  return (
    <div className="rounded-xl border border-[#E3EDE7] bg-[#F6F9F7] px-3.5 py-3">
      <p className="text-[13.5px] font-semibold text-[#101D3A]">
        {parts.weekday}, {parts.month} {parts.day} · {serviceTitle(appt)}
      </p>
      <p className="mt-0.5 text-[12px] text-[#687A93]">
        {appt.doctorName ? `Dr. ${appt.doctorName}` : "Doctor to be assigned"} · {appt.reference}
      </p>
    </div>
  );
}

/**
 * Cancels one appointment and records why. The reason travels to ShanScheduler, where the clinic
 * secretary sees it against the cancelled row.
 */
function CancelDialog({
  candidates,
  target,
  open,
  onOpenChange,
  onSelect,
  onCancelled,
}: {
  candidates: PortalAppointment[];
  target: PortalAppointment | null;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onSelect: (appt: PortalAppointment) => void;
  onCancelled: (appt: PortalAppointment) => void;
}) {
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const reset = () => {
    setReason("");
    setFeedback(null);
  };

  const cancelMutation = useMutation({
    mutationFn: () => cancelPortalAppointment(target!.reference, reason.trim()),
    onSuccess: () => {
      const cancelled = target!;
      reset();
      onCancelled(cancelled);
    },
    onError: (err) => setFeedback(errorMessage(err, "That appointment could not be cancelled.")),
  });

  const canSubmit = reason.trim().length >= CANCEL_REASON_MIN_LEN && !cancelMutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="ace-scroll max-h-[85vh] w-[min(94vw,34rem)] max-w-lg overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
        <DialogHeader className="text-left">
          <DialogTitle className="pr-8 text-[#0B3D2C]">
            {target ? "Cancel this appointment" : "Cancel an appointment"}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {target
              ? "Tell the clinic why you need to cancel. The reason is saved with the appointment."
              : "Choose the appointment you no longer need. The clinic is told the reason you give."}
          </DialogDescription>
        </DialogHeader>
        {feedback ? (
          <p className="mb-2 rounded-xl border border-[#F3C6C6] bg-[#FDE7E7] px-3 py-2.5 text-[12.5px] font-medium text-[#B42318]">
            {feedback}
          </p>
        ) : null}

        {!target ? (
          candidates.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[#DFE9E4] bg-[#F6F9F7] px-4 py-6 text-center text-[13px] text-[#687A93]">
              You have no appointment to cancel.
            </p>
          ) : (
            <ul className="space-y-2">
              {candidates.map((appt) => (
                <li
                  key={appt.reference}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[#E3EDE7] px-3 py-2.5"
                >
                  <span className="min-w-0">
                    <CancelSummary appt={appt} />
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onSelect(appt)}
                    className="flex-shrink-0 rounded-xl border-[#F3C6C6] text-[12.5px] font-semibold text-[#B42318] hover:bg-[#FDE7E7]"
                  >
                    Select
                  </Button>
                </li>
              ))}
            </ul>
          )
        ) : (
          <div className="space-y-4">
            <CancelSummary appt={target} />
            <div>
              <label className="text-[12.5px] font-bold text-[#101D3A]" htmlFor="cancel-reason">
                Reason for cancellation
              </label>
              <Textarea
                id="cancel-reason"
                value={reason}
                maxLength={CANCEL_REASON_MAX_LEN}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. I have been admitted elsewhere and no longer need this visit."
                rows={3}
                className="mt-1.5 rounded-xl border-[#DFE9E4] text-[13.5px]"
              />
              <p className="mt-1 text-[11.5px] text-[#687A93]">
                {reason.trim().length}/{CANCEL_REASON_MAX_LEN} characters. Required.
              </p>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  reset();
                  onOpenChange(false);
                }}
                className="rounded-xl border-[#DFE9E4] text-[13px] font-semibold text-[#101D3A]"
              >
                Keep appointment
              </Button>
              <Button
                type="button"
                disabled={!canSubmit}
                onClick={() => cancelMutation.mutate()}
                className="rounded-xl bg-[#B42318] text-[13px] font-semibold text-white hover:bg-[#9a1d15]"
              >
                {cancelMutation.isPending ? "Cancelling…" : "Cancel appointment"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function PortalAppointmentsPage() {
  const queryClient = useQueryClient();
  // Both outcomes are transient confirmations, so they belong in the corner toast, not in the page body,
  // where a stale banner used to sit above the list long after the patient had moved on.
  const { toast } = useToast();
  const [tab, setTab] = useState<Tab>("upcoming");
  const [details, setDetails] = useState<PortalAppointment | null>(null);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<PortalAppointment | null>(null);
  const [rescheduleHint, setRescheduleHint] = useState(false);

  const appointmentsQuery = useQuery({
    queryKey: ["portal-appointments"],
    queryFn: async () => {
      const lists = await fetchPortalAppointments();
      // A confirmation the clinic made while this page was open is written to the bell by that read, so
      // the badge updates in the same tick instead of waiting for the next notification poll.
      if (lists.notified) {
        void queryClient.invalidateQueries({ queryKey: ["portal-notifications-unread"] });
        void queryClient.invalidateQueries({ queryKey: ["portal-notifications-page"] });
      }
      return lists;
    },
    retry: false,
    // Nothing tells the browser that the clinic confirmed a request, so the page keeps itself current:
    // quickly while something is still awaiting confirmation, quietly once it is settled.
    refetchInterval: (query) =>
      (query.state.data?.upcoming ?? []).some((appt) => appt.status.trim().toLowerCase() === "pending")
        ? APPOINTMENT_POLL_PENDING_MS
        : APPOINTMENT_POLL_SETTLED_MS,
    refetchIntervalInBackground: false,
  });
  const payload = appointmentsQuery.data;
  const lists = useMemo(
    () => ({
      upcoming: payload?.upcoming ?? [],
      past: payload?.past ?? [],
      cancelled: payload?.cancelled ?? [],
    }),
    [payload],
  );
  const rows = lists[tab];
  const cancellable = lists.upcoming;
  // The list polls, so an open dialog has to follow the row instead of freezing the moment it was clicked.
  const liveDetails = useMemo(() => {
    if (!details) return null;
    return (
      [...lists.upcoming, ...lists.past, ...lists.cancelled].find(
        (appt) => appt.reference === details.reference,
      ) ?? details
    );
  }, [details, lists]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["portal-appointments"] });
    void queryClient.invalidateQueries({ queryKey: getGetPortalOverviewQueryKey() });
  };

  const bookingDisabledReason =
    payload && payload.status !== "ok"
      ? "Appointment information is unavailable right now."
      : payload && !payload.bookingEnabled
        ? "Online booking is not available for this account yet. Please use Help & Support."
        : null;

  return (
    <PatientLayout title="APPOINTMENTS" chromeless>
      <div className="mt-1 px-1 sm:px-2 lg:px-3">
        {/* Hero */}
        <section className="relative overflow-hidden rounded-2xl border border-[#E3EDE7] bg-white shadow-[0_10px_30px_rgb(21_61_43_/_0.08)]">
          <div className="relative z-10 flex flex-col gap-4 p-4 sm:p-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 items-center gap-4">
              <span className="hidden h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-[#E4F5EC] text-[#07864B] sm:flex">
                <CalendarDays className="h-7 w-7" strokeWidth={1.9} />
              </span>
              <div className="min-w-0">
                <h2 className="text-[1.75rem] font-extrabold leading-tight text-[#0B3D2C] sm:text-[2.1rem]">
                  Your Appointments
                </h2>
                <p className="mt-1 text-[13.5px] font-medium text-[#687A93] sm:text-[15px]">
                  View, manage, and schedule your hospital appointments.
                </p>
              </div>
            </div>
            <Button
              type="button"
              onClick={() => setBookingOpen(true)}
              disabled={Boolean(bookingDisabledReason)}
              className="flex-shrink-0 rounded-xl bg-[#07864B] px-5 py-3 text-[14px] font-bold text-white shadow-[0_8px_20px_rgb(7_134_75_/_0.25)] hover:bg-[#06753F] disabled:bg-[#9FB6AB]"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Book Appointment
            </Button>
          </div>
          {/* Decorative calendar mark, kept clear of the copy on every width. */}
          <div className="pointer-events-none absolute -right-6 top-1/2 hidden h-40 w-40 -translate-y-1/2 rounded-full bg-[#EAF6EF] md:block lg:right-56 xl:right-64" />
          <svg
            aria-hidden
            viewBox="0 0 120 120"
            className="pointer-events-none absolute right-24 top-1/2 hidden h-24 w-24 -translate-y-1/2 text-[#07864B] lg:block xl:right-72"
          >
            <rect x="18" y="28" width="72" height="64" rx="10" fill="currentColor" opacity="0.16" />
            <rect x="18" y="28" width="72" height="16" rx="8" fill="currentColor" opacity="0.55" />
            <rect x="30" y="54" width="12" height="10" rx="3" fill="currentColor" opacity="0.4" />
            <rect x="48" y="54" width="12" height="10" rx="3" fill="currentColor" opacity="0.4" />
            <rect x="66" y="54" width="12" height="10" rx="3" fill="currentColor" opacity="0.4" />
            <rect x="30" y="70" width="12" height="10" rx="3" fill="currentColor" opacity="0.25" />
            <rect x="48" y="70" width="12" height="10" rx="3" fill="currentColor" opacity="0.25" />
            <circle cx="88" cy="82" r="16" fill="currentColor" />
            <path
              d="M81 82h14M88 75v14"
              stroke="white"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </svg>
        </section>

        {bookingDisabledReason && payload ? (
          <p className="mt-3 rounded-2xl border border-[#F3E2C7] bg-[#FDF7EA] px-4 py-3 text-[13px] font-medium text-[#9A6700]">
            {bookingDisabledReason}
          </p>
        ) : null}

        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
          <div className="min-w-0">
            {/* Tabs */}
            <div className="flex flex-wrap gap-2">
              {TABS.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                const count = lists[item.id].length;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-[13px] font-bold transition ${
                      active
                        ? "bg-[#D8F0E3] text-[#0B3D2C]"
                        : "text-[#4B5B70] hover:bg-[#F1F5F3]"
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                    {item.label}
                    {item.id === "upcoming" && count > 0 ? ` (${count})` : ""}
                  </button>
                );
              })}
            </div>

            <section className="mt-3 rounded-2xl border border-[#E3EDE7] bg-white p-3.5 shadow-[0_10px_30px_rgb(21_61_43_/_0.08)] sm:p-5">
              {appointmentsQuery.isLoading ? (
                <div className="space-y-3">
                  {[0, 1].map((row) => (
                    <div key={row} className="h-[132px] animate-pulse rounded-2xl bg-[#E4F5EC]" />
                  ))}
                </div>
              ) : payload && payload.status !== "ok" ? (
                <div className="rounded-2xl border border-dashed border-[#DFE9E4] bg-[#F6F9F7] px-5 py-10 text-center">
                  <p className="text-sm font-bold text-[#101D3A]">Appointments are unavailable</p>
                  <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-[#687A93]">
                    {payload.message ?? "Please try again shortly."}
                  </p>
                </div>
              ) : rows.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-[#EAF6EF] text-[#07864B]">
                    <CalendarDays className="h-9 w-9" strokeWidth={1.8} />
                  </span>
                  <p className="mt-4 text-[1.05rem] font-extrabold text-[#101D3A]">
                    {tab === "upcoming"
                      ? lists.upcoming.length === 0
                        ? "No upcoming appointments"
                        : "No other upcoming appointments"
                      : tab === "past"
                        ? "No past appointments yet"
                        : "No cancelled appointments"}
                  </p>
                  <p className="mx-auto mt-1.5 max-w-md text-[13.5px] leading-relaxed text-[#687A93]">
                    {tab === "upcoming"
                      ? lists.upcoming.length === 0
                        ? "Schedule a visit and the clinic will confirm it here."
                        : `You currently have ${lists.upcoming.length} upcoming appointment${
                            lists.upcoming.length > 1 ? "s" : ""
                          }.`
                      : tab === "past"
                        ? "Completed visits appear here after your appointment date has passed."
                        : "Requests you cancelled appear here for your records."}
                  </p>
                  {tab === "upcoming" ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setBookingOpen(true)}
                      disabled={Boolean(bookingDisabledReason)}
                      className="mt-4 rounded-xl border-[#07864B] text-[13.5px] font-bold text-[#07864B] hover:bg-[#F1FAF5]"
                    >
                      <Plus className="h-4 w-4" aria-hidden />
                      {lists.upcoming.length === 0 ? "Book an Appointment" : "Book Another Appointment"}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  {rows.map((appt) => (
                    <AppointmentCard
                      key={appt.reference}
                      appt={appt}
                      onView={() => setDetails(appt)}
                      onCancel={() => {
                        setCancelTarget(appt);
                        setCancelOpen(true);
                      }}
                      showCancel={tab === "upcoming"}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Right column */}
          <div className="min-w-0 space-y-4">
            <section className="rounded-2xl border border-[#E3EDE7] bg-white p-4 shadow-[0_10px_30px_rgb(21_61_43_/_0.08)]">
              <h3 className="flex items-center gap-2 text-[1.02rem] font-extrabold text-[#0B3D2C]">
                <Sparkles className="h-4.5 w-4.5 text-[#07864B]" aria-hidden />
                Quick Actions
              </h3>
              <div className="mt-3 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setBookingOpen(true)}
                  disabled={Boolean(bookingDisabledReason)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#E3EDE7] bg-white px-3.5 py-3 text-left text-[13.5px] font-bold text-[#101D3A] transition hover:border-[#07864B] hover:bg-[#F6F9F7] disabled:opacity-55"
                >
                  <span className="flex items-center gap-2.5">
                    <CalendarDays className="h-4 w-4 text-[#07864B]" aria-hidden />
                    Book an Appointment
                  </span>
                  <span className="text-[#687A93]" aria-hidden>
                    ›
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRescheduleHint(true);
                    setBookingOpen(true);
                  }}
                  disabled={Boolean(bookingDisabledReason)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#E3EDE7] bg-white px-3.5 py-3 text-left text-[13.5px] font-bold text-[#101D3A] transition hover:border-[#07864B] hover:bg-[#F6F9F7] disabled:opacity-55"
                >
                  <span className="flex items-center gap-2.5">
                    <CalendarClock className="h-4 w-4 text-[#07864B]" aria-hidden />
                    Reschedule an Appointment
                  </span>
                  <span className="text-[#687A93]" aria-hidden>
                    ›
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setCancelOpen(true)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#E3EDE7] bg-white px-3.5 py-3 text-left text-[13.5px] font-bold text-[#101D3A] transition hover:border-[#07864B] hover:bg-[#F6F9F7]"
                >
                  <span className="flex items-center gap-2.5">
                    <CircleSlash className="h-4 w-4 text-[#07864B]" aria-hidden />
                    Cancel an Appointment
                  </span>
                  <span className="text-[#687A93]" aria-hidden>
                    ›
                  </span>
                </button>
              </div>
            </section>

            <section className="rounded-2xl border border-[#E3EDE7] bg-white p-4 shadow-[0_10px_30px_rgb(21_61_43_/_0.08)]">
              <h3 className="flex items-center gap-2 text-[1.02rem] font-extrabold text-[#0B3D2C]">
                <Info className="h-4.5 w-4.5 text-[#07864B]" aria-hidden />
                Appointment Notes
              </h3>
              <ul className="mt-3 space-y-3 rounded-2xl bg-[#F1FAF5] px-3.5 py-3.5">
                {[
                  "Please arrive at least 15 minutes before your scheduled time.",
                  "Bring a valid ID and any relevant medical documents (e.g., previous results, prescriptions).",
                  "For rescheduling or cancellation, you may do it online at least 4 hours before your appointment.",
                ].map((note) => (
                  <li key={note} className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-4.5 w-4.5 flex-shrink-0 items-center justify-center rounded-full bg-[#07864B] text-white">
                      <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
                    </span>
                    <span className="text-[12.5px] leading-relaxed text-[#2A3B52]">{note}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-[12px] leading-relaxed text-[#687A93]">
                Bookings are requests: the clinic secretary confirms them and assigns the time. See your
                full care history from the account menu.
              </p>
            </section>
          </div>
        </div>
      </div>

      <AppointmentDetailsDialog
        appt={liveDetails}
        open={details != null}
        onOpenChange={(next) => (!next ? setDetails(null) : undefined)}
      />

      <BookingDialog
        open={bookingOpen}
        hint={
          rescheduleHint
            ? "The clinic has no reschedule action: book the new date here, then cancel the request you no longer need."
            : null
        }
        onOpenChange={(next) => {
          setBookingOpen(next);
          if (!next) setRescheduleHint(false);
        }}
        onBooked={(reference) => {
          setBookingOpen(false);
          setRescheduleHint(false);
          setTab("upcoming");
          toast({
            title: reference ? `Request ${reference} sent` : "Request sent",
            description: "The clinic will confirm it, then it appears here. Watch your email for the confirmation.",
            duration: TOAST_DISMISS_MS,
          });
          refresh();
        }}
      />

      <CancelDialog
        candidates={cancellable}
        target={cancelTarget}
        open={cancelOpen}
        onOpenChange={(next) => {
          setCancelOpen(next);
          if (!next) setCancelTarget(null);
        }}
        onSelect={setCancelTarget}
        onCancelled={(appt) => {
          setCancelOpen(false);
          setCancelTarget(null);
          toast({
            title: `Appointment ${appt.reference} cancelled`,
            description: "The clinic has your reason.",
            duration: TOAST_DISMISS_MS,
          });
          refresh();
        }}
      />
    </PatientLayout>
  );
}
