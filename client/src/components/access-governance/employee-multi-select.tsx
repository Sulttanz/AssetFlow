import { useMemo, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type EmployeeChoice = {
  id: string;
  employeeId: string | null;
  firstName: string;
  lastName: string;
  email?: string | null;
  department?: string | null;
};

const MAX_VISIBLE_MATCHES = 50;
const MAX_SELECTED_EMPLOYEES = 25;

export function EmployeeMultiSelect({
  employees,
  selectedIds,
  onChange,
  disabled = false,
  loading = false,
  direction = "ltr",
  t,
}: {
  employees: EmployeeChoice[];
  selectedIds: string[];
  onChange: (selectedIds: string[]) => void;
  disabled?: boolean;
  loading?: boolean;
  direction?: "ltr" | "rtl";
  t: (key: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const visibleEmployees = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const matches = query
      ? employees.filter(employee => [
          employee.firstName,
          employee.lastName,
          `${employee.firstName} ${employee.lastName}`,
          employee.employeeId,
          employee.email,
          employee.department,
        ].some(value => String(value ?? "").toLocaleLowerCase().includes(query)))
      : employees;
    return matches.slice(0, MAX_VISIBLE_MATCHES);
  }, [employees, search]);
  const selectedEmployees = selectedIds
    .map(id => employees.find(employee => employee.id === id))
    .filter((employee): employee is EmployeeChoice => Boolean(employee));

  const toggleEmployee = (employeeId: string) => {
    if (selectedIds.includes(employeeId)) {
      onChange(selectedIds.filter(id => id !== employeeId));
    } else if (selectedIds.length < MAX_SELECTED_EMPLOYEES) {
      onChange([...selectedIds, employeeId]);
    }
  };

  return (
    <div className="space-y-2" dir={direction}>
      <div className="flex items-center gap-2">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-label={t("Choose employees")}
              aria-expanded={open}
              disabled={disabled || loading || employees.length === 0}
              className="min-w-0 flex-1 justify-between font-normal"
            >
              <span className="truncate">{t("Add employees")}</span>
              <ChevronDown className="ms-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-0 p-0" dir={direction}>
            <Command shouldFilter={false} dir={direction} label={t("Search employees")}>
              <CommandInput
                value={search}
                onValueChange={setSearch}
                placeholder={t("Search by name, employee code, email, or department…")}
                aria-label={t("Search employees")}
              />
              <CommandList>
                <CommandEmpty>
                  {loading ? t("Loading employees…") : t("No employees match this search.")}
                </CommandEmpty>
                <CommandGroup>
                  {visibleEmployees.map(employee => {
                    const selected = selectedIds.includes(employee.id);
                    const fullName = `${employee.firstName} ${employee.lastName}`;
                    return (
                      <CommandItem
                        key={employee.id}
                        value={employee.id}
                        onSelect={() => toggleEmployee(employee.id)}
                        disabled={!selected && selectedIds.length >= MAX_SELECTED_EMPLOYEES}
                      >
                        <Check className={`h-4 w-4 ${selected ? "opacity-100" : "opacity-0"}`} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{fullName}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {[employee.employeeId, employee.email, employee.department].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
                {employees.filter(employee => {
                  const query = search.trim().toLocaleLowerCase();
                  return !query || [
                    employee.firstName,
                    employee.lastName,
                    `${employee.firstName} ${employee.lastName}`,
                    employee.employeeId,
                    employee.email,
                    employee.department,
                  ].some(value => String(value ?? "").toLocaleLowerCase().includes(query));
                }).length > MAX_VISIBLE_MATCHES && (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    {t("Showing the first 50 matches. Keep typing to narrow the list.")}
                  </p>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        <Badge variant="secondary" aria-label={t("Selected employee count")}>
          {selectedIds.length}/25
        </Badge>
      </div>
      {selectedEmployees.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={t("Selected employees")}>
          {selectedEmployees.map(employee => {
            const fullName = `${employee.firstName} ${employee.lastName}`;
            return (
              <li key={employee.id}>
                <Badge variant="secondary" className="gap-1 py-1 pe-1">
                  <span>{fullName}</span>
                  <button
                    type="button"
                    className="ms-1 rounded-full p-0.5 hover:bg-background/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`${t("Remove employee")} ${fullName}`}
                    onClick={() => toggleEmployee(employee.id)}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
      {selectedIds.length >= MAX_SELECTED_EMPLOYEES && (
        <p className="text-xs text-muted-foreground">{t("You can select up to 25 employees per request.")}</p>
      )}
    </div>
  );
}
