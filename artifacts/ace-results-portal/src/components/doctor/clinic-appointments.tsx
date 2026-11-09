import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { normalizeStatus, type DoctorAppointment } from "@/lib/doctor-appointments";

const STATUS_TONES: Record<string, string> = {
  scheduled: "bg-[hsl(var(--doc-blue-soft))] text-[hsl(var(--doc-blue))]",
  in_progress: "bg-[hsl(var(--doc-maroon-soft))] text-[hsl(var(--doc-maroon))]",
  completed: "bg-[hsl(var(--doc-green-soft))] text-[hsl(var(--doc-green))]",
  cancelled: "bg-[hsl(var(--doc-elevated))] text-[hsl(var(--doc-muted))]",
  unknown: "bg-[hsl(var(--doc-elevated))] text-[hsl(var(--doc-muted))]",
};

const STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  unknown: "Unknown",
};

export function AppointmentStatusBadge({ status }: { status: string }) {
  const key = normalizeStatus(status);
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONES[key]}`}>
      {STATUS_LABELS[key]}
    </span>
  );
}

function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/** Clinic card for the doctor's day: name, booking reference and reason only — details open on click. */
export function ClinicAppointmentCard({
  appointment,
  onSelect,
}: {
  appointment: DoctorAppointment;
  onSelect: (appointment: DoctorAppointment) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(appointment)}
      aria-label={`Open appointment ${appointment.appointmentReference} for ${appointment.patientName}`}
      className="doc-card w-full rounded-xl border border-[hsl(var(--doc-border))] bg-white px-3 py-2.5 text-left transition hover:border-[hsl(var(--doc-green))] hover:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--doc-green))]"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-semibold text-[hsl(var(--doc-text))]">
          {appointment.patientName}
        </p>
        {appointment.time ? (
          <span className="flex-shrink-0 text-xs font-semibold doc-muted">{appointment.time}</span>
        ) : null}
      </div>
      <p className="mt-0.5 truncate font-mono text-[11px] doc-muted">
        {appointment.appointmentReference || "—"}
      </p>
      <p className="mt-1 line-clamp-2 text-xs text-[hsl(var(--doc-text))]">
        {appointment.reasonForVisit || "No reason recorded"}
      </p>
    </button>
  );
}

function Detail({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide doc-muted">{label}</p>
      <p className="mt-0.5 text-sm font-medium break-words text-[hsl(var(--doc-text))]">{value || "—"}</p>
    </div>
  );
}

/** Complete ShanScheduler booking, shown when a clinic card is opened. */
export function ClinicAppointmentDetailDialog({
  appointment,
  open,
  onOpenChange,
}: {
  appointment: DoctorAppointment | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open && appointment !== null} onOpenChange={onOpenChange}>
      <DialogContent className="doctor-shell max-w-lg bg-[hsl(var(--doc-card))] text-[hsl(var(--doc-text))] border-[hsl(var(--doc-border))] sm:rounded-2xl">
        {appointment ? (
          <>
            <DialogHeader>
              <DialogTitle className="text-[hsl(var(--doc-text))]">{appointment.patientName}</DialogTitle>
              <DialogDescription className="doc-muted font-mono">
                {appointment.appointmentReference || "ShanScheduler appointment"}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 sm:grid-cols-2">
              <Detail label="Date" value={longDate(appointment.date)} />
              <Detail label="Time" value={appointment.time} />
              <div>
                <p className="text-[11px] uppercase tracking-wide doc-muted">Status</p>
                <div className="mt-0.5">
                  <AppointmentStatusBadge status={String(appointment.status)} />
                </div>
              </div>
              <Detail label="HIS ID" value={appointment.patientHisId} />
              <Detail label="Department" value={appointment.departmentName} />
              <Detail label="Specialty" value={appointment.specialtyName} />
              <Detail label="Doctor" value={appointment.doctorName} />
              <div className="sm:col-span-2">
                <Detail label="Reason for visit" value={appointment.reasonForVisit} />
              </div>
            </div>
            <p className="text-[11px] doc-muted">
              Booked in ShanScheduler. The Doctor Portal shows this appointment read-only.
            </p>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
