import { useEffect, useRef, useState } from "react";
import {
  lookupHospitalDoctor,
  searchHospitalDoctors,
  type HospitalDoctorLink,
} from "@/lib/admin-api";

const MIN_QUERY = 2;
const DEBOUNCE_MS = 350;
const ID_LOOKUP_MS = 600;

type PickerState =
  | { kind: "idle" }
  | { kind: "too_short" }
  | { kind: "searching" }
  | { kind: "ready"; term: string; rows: HospitalDoctorLink[]; truncated: boolean }
  | { kind: "failed"; message: string };

type LinkedState =
  | { kind: "empty" }
  | { kind: "checking" }
  | { kind: "resolved"; doctor: HospitalDoctorLink | null }
  | { kind: "unknown" };

function describe(doctor: HospitalDoctorLink): string {
  if (!doctor.voucherCount) return "No DOCTORS vouchers yet";
  const last = doctor.lastVoucherDate ? `last ${doctor.lastVoucherDate}` : "dates unknown";
  return `${doctor.voucherCount} professional-fee voucher${doctor.voucherCount === 1 ? "" : "s"}, ${last}`;
}

/**
 * Read-only LiveDB_ACE physician search. Picking a result prefills editable
 * fields in the dialog; it never writes to LiveDB_ACE, and the account itself
 * is saved into ACE_ResultsPortal.
 */
export function HisDoctorPicker({
  value,
  currentUsername,
  onSelect,
}: {
  value: string;
  currentUsername?: string;
  onSelect: (doctor: HospitalDoctorLink | null) => void;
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
      searchHospitalDoctors(trimmed)
        .then((result) => {
          if (request !== searchSeq.current) return;
          if (result.status !== "ok") {
            setState({
              kind: "failed",
              message:
                result.message ??
                "LiveDB_ACE could not be searched right now. You can still type the HIS Datacenter ID manually.",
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
              "LiveDB_ACE could not be searched right now. You can still type the HIS Datacenter ID manually and save.",
          });
        });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [term]);

  useEffect(() => {
    const datacenterId = value.trim();
    const request = ++linkedSeq.current;
    if (!datacenterId) {
      setLinked({ kind: "empty" });
      return;
    }
    setLinked({ kind: "checking" });
    // The ID box is typed into, so resolve only the number actually finished.
    const timer = setTimeout(() => {
      lookupHospitalDoctor(datacenterId)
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
    }, ID_LOOKUP_MS);
    return () => clearTimeout(timer);
  }, [value]);

  function choose(doctor: HospitalDoctorLink) {
    onSelect(doctor);
    setTerm("");
    setState({ kind: "idle" });
  }

  return (
    <div className="rounded-lg border border-[#DDE5E0] bg-[#F7FAF8] p-3">
      <p className="text-[12px] font-medium text-[#17221D]">Find this doctor in LiveDB_ACE</p>

      {linked.kind !== "empty" ? (
        <div className="mt-2 rounded-md border border-[#CBE0D3] bg-white px-3 py-2">
          {linked.kind === "checking" ? (
            <p className="text-[12px] text-[#64706A]">Checking LiveDB_ACE…</p>
          ) : linked.kind === "unknown" ? (
            <p className="text-[12px] text-[#64706A]">
              Linked to <span className="font-mono text-[11px]">{value}</span>. LiveDB_ACE
              can&apos;t be checked right now, so the name is unknown.
            </p>
          ) : linked.doctor ? (
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[12px] font-semibold text-[#153D2B]">
                  {linked.doctor.fullName}{" "}
                  <span className="font-mono text-[11px] font-normal text-[#2F7D4A]">
                    {linked.doctor.datacenterId}
                  </span>
                </p>
                <p className="text-[11px] text-[#64706A]">{describe(linked.doctor)}</p>
              </div>
              <button
                type="button"
                onClick={() => onSelect(null)}
                className="rounded-md border border-[#DDE5E0] px-2 py-1 text-[11px] text-[#17221D]"
              >
                Unlink
              </button>
            </div>
          ) : (
            <p className="text-[12px] text-[#8E3344]">
              LiveDB_ACE has no DOCTORS payable record with Datacenter ID{" "}
              <span className="font-mono">{value}</span>. The Payments page will show nothing for
              this account.
            </p>
          )}
        </div>
      ) : null}

      <input
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        placeholder='Search the hospital name, e.g. "SALONGA"'
        className="mt-2 h-10 w-full rounded-md border border-[#DDE5E0] bg-white px-3 text-sm"
        aria-label="Search LiveDB_ACE doctors"
      />

      <div className="mt-2">
        {state.kind === "idle" ? (
          <p className="text-[11px] text-[#64706A]">
            {value
              ? "Search to replace this link."
              : "Pick the doctor and the name plus HIS Datacenter ID fill in. You can still edit every field before saving — the account is stored in ACE_ResultsPortal, never in LiveDB_ACE."}
          </p>
        ) : state.kind === "too_short" ? (
          <p className="text-[11px] text-[#64706A]">Type at least 2 characters to search.</p>
        ) : state.kind === "searching" ? (
          <p className="text-[11px] text-[#64706A]">Searching LiveDB_ACE…</p>
        ) : state.kind === "failed" ? (
          <p className="text-[11px] text-[#8E3344]">{state.message}</p>
        ) : state.rows.length === 0 ? (
          <p className="text-[11px] text-[#64706A]">
            LiveDB_ACE has no DOCTORS payable record matching &ldquo;{state.term}&rdquo;. Save the
            account anyway and type the HIS Datacenter ID later.
          </p>
        ) : (
          <>
            <p className="text-[11px] text-[#64706A]">
              {state.rows.length} doctor{state.rows.length === 1 ? "" : "s"} in LiveDB_ACE match
              {state.truncated ? " (showing the first 50 — refine the search)" : ""}.
            </p>
            <ul className="ace-scroll mt-1 max-h-44 space-y-1 overflow-y-auto">
              {state.rows.map((doctor) => {
                const claimed =
                  doctor.linkedTo && doctor.linkedTo.username !== currentUsername
                    ? doctor.linkedTo
                    : null;
                return (
                  <li key={doctor.datacenterId}>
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
                            {doctor.datacenterId}
                          </span>
                        </span>
                        <span className="block text-[11px] text-[#64706A]">{describe(doctor)}</span>
                      </span>
                      <span className="text-[11px] text-[#64706A]">
                        {claimed
                          ? `Linked to ${claimed.username} — unlink that account first`
                          : doctor.linkedTo
                            ? "This account"
                            : "Use"}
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
