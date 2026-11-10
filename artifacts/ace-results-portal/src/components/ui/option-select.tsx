import { type ButtonHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type SelectOption = { value: string; label: string; disabled?: boolean };

/**
 * Radix reserves the empty string for its placeholder, so an option that really
 * means "no value" (All departments, not linked) travels under this sentinel and
 * is converted back on the way out.
 */
const EMPTY_SENTINEL = "__option_select_empty__";

function wire(value: string) {
  return value === "" ? EMPTY_SENTINEL : value;
}

function unwire(value: string) {
  return value === EMPTY_SENTINEL ? "" : value;
}

/**
 * One dropdown for the whole app: the same rounded trigger, the same checked
 * row, and a list that scrolls instead of the operating system's blue panel.
 * Values stay plain strings, so every call site keeps its own state shape.
 */
export function OptionSelect({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  ariaLabel,
  className,
  id,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  id?: string;
} & Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "value" | "onChange" | "disabled" | "id" | "className" | "aria-label"
>) {
  const selected = options.find((option) => wire(option.value) === wire(value));
  return (
    <Select
      value={selected ? wire(value) : undefined}
      onValueChange={(next) => onChange(unwire(next))}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        {...rest}
        title={selected?.label}
        className={cn(
          "h-10 w-auto min-w-[9.5rem] gap-2 rounded-xl border border-[#DDE5E0] bg-white px-3 text-sm font-medium text-[#17221D] shadow-none transition-colors hover:border-[#BFD3C6] focus:border-[#2F7D4A] focus:ring-2 focus:ring-[#2F7D4A]/20 disabled:cursor-not-allowed disabled:opacity-60",
          className,
        )}
      >
        <SelectValue placeholder={placeholder} className={cn(!selected && "text-[#8B9A90]")} />
      </SelectTrigger>
      <SelectContent
        position="popper"
        className="z-[1200] max-h-[min(20rem,var(--radix-select-content-available-height))] rounded-xl border border-[#E3E8E4] bg-white p-1 shadow-[0_12px_32px_-12px_rgba(21,61,43,0.35)]"
      >
        {options.map((option) => (
          <SelectItem
            key={wire(option.value)}
            value={wire(option.value)}
            disabled={option.disabled}
            className="rounded-lg py-2 pl-2.5 pr-8 text-sm text-[#17221D] outline-none transition-colors focus:bg-[#EAF5EE] focus:text-[#153D2B] data-[state=checked]:font-semibold data-[state=checked]:text-[#153D2B]"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
