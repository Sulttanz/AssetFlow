import { useMemo, useState, type ButtonHTMLAttributes, type Ref } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type PickerOption = {
  value: string;
  label: string;
  description?: string;
};

export function SearchablePicker({
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder = "Search options…",
  emptyMessage = "No matching options.",
  disabled,
  className,
  id,
  ariaLabel,
  triggerRef,
  triggerProps,
  clearable = false,
  clearLabel = "Clear selection",
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  options: PickerOption[];
  placeholder: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
  triggerRef?: Ref<HTMLButtonElement>;
  triggerProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  clearable?: boolean;
  clearLabel?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = useMemo(() => options.find(option => option.value === value), [options, value]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          {...triggerProps}
          ref={triggerRef}
          type="button"
          variant="outline"
          role="combobox"
          id={id}
          aria-label={ariaLabel}
          aria-expanded={open}
          data-testid={testId}
          className={cn("w-full justify-between font-normal", className)}
          disabled={disabled ?? triggerProps?.disabled}
        >
          <span className="min-w-0 truncate text-start">{selected?.label ?? placeholder}</span>
          <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-0 max-w-[calc(100vw-2rem)] p-0">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyMessage}</CommandEmpty>
            <CommandGroup>
              {clearable && value && (
                <CommandItem
                  value={`clear selection ${clearLabel}`}
                  onSelect={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  <Check className="me-2 h-4 w-4 opacity-0" />
                  <span className="text-muted-foreground">{clearLabel}</span>
                </CommandItem>
              )}
              {options.map(option => (
                <CommandItem
                  key={option.value}
                  value={`${option.label} ${option.description ?? ""} ${option.value}`}
                  onSelect={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                >
                  <Check className={cn("me-2 h-4 w-4", value === option.value ? "opacity-100" : "opacity-0")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.label}</span>
                    {option.description && <span className="block truncate text-xs text-muted-foreground">{option.description}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
