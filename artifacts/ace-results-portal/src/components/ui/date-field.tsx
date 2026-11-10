import { useState, type ButtonHTMLAttributes } from "react";
import { CalendarDays } from "lucide-react";
import { addYears, format, isValid, parse, startOfMonth, subYears } from "date-fns";
import type { Matcher } from "react-day-picker";

import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export const ISO_DATE = "yyyy-MM-dd";

export function dayFromIso(value: string | undefined | null): Date | undefined {
  if (!value) return undefined;
  const parsed = parse(value, ISO_DATE, new Date());
  return isValid(parsed) ? parsed : undefined;
}

export function isoFromDay(value: Date): string {
  return format(value, ISO_DATE);
}

/**
 * The grid plus its shortcuts. Bounds come from the same `min`/`max` ISO strings
 * the native input used, so a field that refused a future date still does.
 */
export function CalendarPicker({
  selected,
  min,
  max,
  clearable = true,
  onPick,
  onClear,
}: {
  selected?: Date;
  min?: string;
  max?: string;
  clearable?: boolean;
  onPick: (day: Date) => void;
  onClear?: () => void;
}) {
  const today = new Date();
  const minDate = dayFromIso(min);
  const maxDate = dayFromIso(max);

  let startMonth = startOfMonth(minDate ?? subYears(today, 100));
  let endMonth = startOfMonth(maxDate ?? addYears(today, 2));
  if (endMonth < startMonth) {
    startMonth = startOfMonth(today);
    endMonth = startOfMonth(today);
  }

  const disabledMatchers: Matcher[] = [];
  if (minDate) disabledMatchers.push({ before: minDate });
  if (maxDate) disabledMatchers.push({ after: maxDate });

  const todayAllowed = (!minDate || today >= minDate) && (!maxDate || today <= maxDate);

  return (
    <>
      <Calendar
        mode="single"
        captionLayout="dropdown"
        selected={selected}
        defaultMonth={selected ?? (minDate && minDate > today ? minDate : today)}
        startMonth={startMonth}
        endMonth={endMonth}
        disabled={disabledMatchers}
        onSelect={(date) => date && onPick(date)}
        className="text-[#17221D]"
      />
      <div className="flex items-center justify-between gap-2 border-t border-[#EDF2EE] px-3 py-2">
        <button
          type="button"
          disabled={!todayAllowed}
          onClick={() => onPick(today)}
          className="rounded-lg px-2 py-1 text-xs font-semibold text-[#2F7D4A] hover:bg-[#EAF5EE] disabled:opacity-50"
        >
          Today
        </button>
        {clearable && onClear ? (
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg px-2 py-1 text-xs font-semibold text-[#64706A] hover:bg-[#F2F5F3]"
          >
            Clear
          </button>
        ) : null}
      </div>
    </>
  );
}

export const calendarPopoverClass =
  "z-[1200] w-auto rounded-2xl border border-[#E3E8E4] bg-white p-0 shadow-[0_18px_44px_-16px_rgba(21,61,43,0.4)]";

/**
 * The app's date control. Same contract as `<input type="date">` — an ISO
 * `yyyy-MM-dd` string in and out, plus `min`/`max` — so swapping it in never
 * changes what a page stores, only how it is picked.
 */
export function DateField({
  value,
  onChange,
  min,
  max,
  disabled,
  clearable = true,
  placeholder = "Select a date",
  ariaLabel,
  className,
  id,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  clearable?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  id?: string;
} & Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "value" | "onChange" | "disabled" | "id" | "className" | "placeholder" | "aria-label" | "type"
>) {
  const [open, setOpen] = useState(false);
  const selected = dayFromIso(value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          aria-label={ariaLabel}
          {...rest}
          className={cn(
            "flex h-10 min-w-[9.5rem] items-center gap-2 rounded-xl border border-[#DDE5E0] bg-white px-3 text-sm font-medium text-[#17221D] transition-colors hover:border-[#BFD3C6] focus:border-[#2F7D4A] focus:outline-none focus:ring-2 focus:ring-[#2F7D4A]/20 disabled:cursor-not-allowed disabled:opacity-60",
            !selected && "text-[#8B9A90]",
            className,
          )}
        >
          <CalendarDays className="h-4 w-4 flex-shrink-0 text-[#2F7D4A]" />
          <span className="truncate tabular-nums">
            {selected ? format(selected, "dd MMM yyyy") : placeholder}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className={calendarPopoverClass}>
        <CalendarPicker
          selected={selected}
          min={min}
          max={max}
          clearable={clearable && Boolean(value)}
          onPick={(day) => {
            onChange(isoFromDay(day));
            setOpen(false);
          }}
          onClear={() => {
            onChange("");
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
