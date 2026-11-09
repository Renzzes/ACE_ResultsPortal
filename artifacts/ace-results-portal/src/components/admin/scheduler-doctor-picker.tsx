import { useEffect, useRef, useState } from "react";
import {
  lookupSchedulerDoctor,
  searchSchedulerDoctors,
  type SchedulerDoctorLink,
} from "@/lib/admin-api";

const MIN_QUERY = 2;
const DEBOUNCE_MS = 350;

type PickerState =
  | { kind: "idle" }
  | { kind: "too_short" }
  | { kind: "searching" }
  | { kind: "ready"; term: string; rows: SchedulerDoctorLink[]; truncated: boolean }
  | { kind: "failed"; message: string };

type LinkedState =
  | { kind: "empty" }
  | { kind: "checking" }
  | { kind: "resolved"; doctor: SchedulerDoctorLink | null }
  | { kind: "unknown" };

function describe(doctor: SchedulerDoctorLink): string {
  return [doctor.departmentName, doctor.specialtyName].filter(Boolean).join(" · ");
}

export function SchedulerDoctorPicker({
  value,
  currentUsername,
  onChange,
}: {
  value: string;
  currentUsername?: string;
  onChange: (schedulerDoctorId: string) => void;
}) {
  const [term, setTerm] = useState("");
  const [state, setState] = useState<PickerState>({ kind: "idle" });
  const [linked, setLinked] = useState<LinkedState>(value ? { kind: "checking" } : { kind: "empty" });
  const searchSeq = useRef(0);
  const linkedSeq = useRef(0);

  useEffect(() => {
    const trimmed = term.trim();
    const request = ++searchSeq.current;
    if (!trimmed) {
      setState({ kind: "idle" });
      return;
    }
    if (trimmed.length < MIN_QUERY) {
      setState({ kind: "too_short" });
      return;
    }

    setState({ kind: "searching" });
    const timer = setTimeout(() => {
      searchSchedulerDoctors(trimmed)
        .then((result) => {
          if (request !== searchSeq.current) return;
          if (result.status !== "ok") {
            setState({
              kind: "failed",
              message:
                result.message ??
                "ShanScheduler could not be searched right now. You can still save this account.",
            });
            return;
          }
          setState({
            kind: "ready",
            term: trimmed,
            rows: result.doctors,
            truncated: result.truncated,
          });
        })
        .catch(() => {
          if (request !== searchSeq.current) return;
          setState({
            kind: "failed",
            message:
              "ShanScheduler could not be searched right now. You can still save this account and link it later.",
          });
        });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [term]);

  useEffect(() => {
    const doctorId = value.trim();
    const request = ++linkedSeq.current;
    if (!doctorId) {
      setLinked({ kind: "empty" });
      return;
    }
    setLinked({ kind: "checking" });
    lookupSchedulerDoctor(doctorId)
      .then((result) => {
        if (request !== linkedSeq.current) return;
        if (result.status !== "ok") {
          setLinked({ kind: "unknown" });
          return;
        }
        setLinked({ kind: "resolved", doctor: result.doctors[0] ?? null });
      })
      .catch(() => {
        if (request !== linkedSeq.current) return;
        setLinked({ kind: "unknown" });
      });
  }, [value]);

  function choose(doctor: SchedulerDoctorLink) {
    onChange(doctor.id);
    setTerm("");
    setState({ kind: "idle" });
  }

  return (
    <div className="rounded-lg border border-[#DDE5E0] bg-[#F7FAF8] p-3">
      <p className="text-[12px] font-medium text-[#17221D]">Link to ShanScheduler doctor</p>

      {linked.kind !== "empty" ? (
        <div className="mt-2 rounded-md border border-[#CBE0D3] bg-white px-3 py-2">
          {linked.kind === "checking" ? (
            <p className="text-[12px] text-[#64706A]">Checking ShanScheduler…</p>
          ) : linked.kind === "unknown" ? (
            <p className="text-[12px] text-[#64706A]">
              Linked to <span className="font-semibold">{value}</span>. ShanScheduler can&apos;t be
              checked right now, so the name is unknown.
            </p>
          ) : linked.doctor ? (
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[12px] font-semibold text-[#153D2B]">
                  {linked.doctor.fullName}{" "}
                  <span className="font-mono text-[11px] font-normal text-[#2F7D4A]">
                    {linked.doctor.id}
                  </span>
                </p>
                {describe(linked.doctor) ? (
                  <p className="text-[11px] text-[#64706A]">{describe(linked.doctor)}</p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => onChange("")}
                className="rounded-md border border-[#DDE5E0] px-2 py-1 text-[11px] text-[#17221D]"
              >
                Unlink
              </button>
            </div>
          ) : (
            <p className="text-[12px] text-[#8E3344]">
              ShanScheduler has no doctor with ID <span className="font-mono">{value}</span>. Clinic
              appointments will not reach this account.
            </p>
          )}
        </div>
      ) : null}

      <input
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        placeholder='Search by name or ID, e.g. "Abad" or "DOC-3001"'
        className="mt-2 h-10 w-full rounded-md border border-[#DDE5E0] bg-white px-3 text-sm"
        aria-label="Search ShanScheduler doctors"
      />

      <div className="mt-2">
        {state.kind === "idle" ? (
          <p className="text-[11px] text-[#64706A]">
            {value
              ? "Search to replace this link."
              : "Search for the doctor and pick it — the ID fills itself in. A doctor with no clinic can stay unlinked and still use the Doctor Portal."}
          </p>
        ) : state.kind === "too_short" ? (
          <p className="text-[11px] text-[#64706A]">Type at least 2 characters to search.</p>
        ) : state.kind === "searching" ? (
          <p className="text-[11px] text-[#64706A]">Searching ShanScheduler…</p>
        ) : state.kind === "failed" ? (
          <p className="text-[11px] text-[#8E3344]">{state.message}</p>
        ) : state.rows.length === 0 ? (
          <p className="text-[11px] text-[#64706A]">
            ShanScheduler has no doctor matching &ldquo;{state.term}&rdquo;. Save the account anyway
            — it simply won&apos;t receive clinic appointments — or search by the exact ID.
          </p>
        ) : (
          <>
            <p className="text-[11px] text-[#64706A]">
              {state.rows.length} doctor{state.rows.length === 1 ? "" : "s"} in ShanScheduler match
              {state.truncated ? " (showing the first 50 — refine the search)" : ""}.
            </p>
            <ul className="ace-scroll mt-1 max-h-44 space-y-1 overflow-y-auto">
              {state.rows.map((doctor) => {
                const claimed =
                  doctor.linkedTo && doctor.linkedTo.username !== currentUsername
                    ? doctor.linkedTo
                    : null;
                return (
                  <li key={doctor.id}>
                    <button
                      type="button"
                      disabled={Boolean(claimed)}
                      onClick={() => choose(doctor)}
                      className="flex w-full items-start justify-between gap-2 rounded-md border border-[#DDE5E0] bg-white px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span>
                        <span className="block text-[12px] font-semibold text-[#153D2B]">
                          {doctor.fullName || "Name not recorded"}{" "}
                          <span className="font-mono text-[11px] font-normal text-[#2F7D4A]">
                            {doctor.id}
                          </span>
                        </span>
                        {describe(doctor) ? (
                          <span className="block text-[11px] text-[#64706A]">
                            {describe(doctor)}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-[11px] text-[#64706A]">
                        {claimed
                          ? `Linked to ${claimed.username} — unlink that account first`
                          : doctor.linkedTo
                            ? "This account"
                            : "Link"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
