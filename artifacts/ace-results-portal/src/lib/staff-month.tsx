import { useCallback, useState } from "react";

/** Selected month index (0–11), or null for "All months". */
export type StaffMonth = number | null;

export type StaffMonthFilter = { month: StaffMonth; onChange: (month: StaffMonth) => void };

const STORAGE_KEY = "ace_staff_month_filter";

function readStoredMonth(): StaffMonth {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw == null || raw === "") return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 && value <= 11 ? value : null;
  } catch {
    return null;
  }
}

/** Month selection shared by Patients and Results within this browser tab. */
export function useStaffMonthFilter(): StaffMonthFilter {
  const [month, setMonth] = useState<StaffMonth>(readStoredMonth);
  const onChange = useCallback((next: StaffMonth) => {
    setMonth(next);
    try {
      if (next == null) sessionStorage.removeItem(STORAGE_KEY);
      else sessionStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      /* storage unavailable: keep in-memory selection */
    }
  }, []);
  return { month, onChange };
}

export type StaffMonthRange = {
  /** Inclusive start (local midnight on the 1st). */
  start: Date;
  /** Exclusive end (local midnight on the 1st of the next month). */
  end: Date;
  /** e.g. "December 2025". */
  label: string;
};

/**
 * Months resolve to their most recent occurrence: in October 2026, "December"
 * means December 2025, so every choice can contain data.
 */
export function staffMonthRange(month: StaffMonth, now: Date = new Date()): StaffMonthRange | null {
  if (month == null || month < 0 || month > 11) return null;
  const year = month > now.getMonth() ? now.getFullYear() - 1 : now.getFullYear();
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 1);
  const label = start.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  return { start, end, label };
}

function toDateInput(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** First and last day of the selected month as ISO yyyy-MM-dd field values. */
export function monthDateInputs(month: StaffMonth, now: Date = new Date()): { from: string; to: string } {
  const range = staffMonthRange(month, now);
  if (!range) return { from: "", to: "" };
  const lastDay = new Date(range.end.getFullYear(), range.end.getMonth(), 0);
  return { from: toDateInput(range.start), to: toDateInput(lastDay) };
}

/** Local midnight at the start of a YYYY-MM-DD day, as an instant. */
export function localDayStartIso(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!, 0, 0, 0, 0).toISOString();
}

/** Last millisecond of a YYYY-MM-DD day in local time, so the whole day is included. */
export function localDayEndIso(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!, 23, 59, 59, 999).toISOString();
}
