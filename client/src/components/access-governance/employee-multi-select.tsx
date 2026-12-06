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
  id: string | number | null | undefined;
  employeeId?: string | number | null;
  employeeCode?: string | number | null;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  department?: string | null;
  departmentDetails?: { name?: string | null } | null;
};

type NormalizedEmployeeChoice = Omit<EmployeeChoice, "id"> & { id: string };

const MAX_VISIBLE_MATCHES = 50;
const MAX_SELECTED_EMPLOYEES = 25;

function normalizeEmployeeId(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function normalizeEmployeeText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function getEmployeeName(employee: EmployeeChoice): string {
  return normalizeEmployeeText(employee.name)
    || [employee.firstName, employee.lastName].map(normalizeEmployeeText).filter(Boolean).join(" ")
    || normalizeEmployeeText(employee.employeeCode ?? employee.employeeId)
    || normalizeEmployeeText(employee.email)
    || normalizeEmployeeId(employee.id);
}

function getEmployeeSearchValues(employee: EmployeeChoice): string[] {
  return [
    getEmployeeName(employee),
    employee.firstName,
    employee.lastName,
    employee.employeeId,
    employee.employeeCode,
    employee.email,
    employee.department,
    employee.departmentDetails?.name,
  ].map(normalizeEmployeeText).filter(Boolean);
}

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
  const normalizedEmployees = useMemo<NormalizedEmployeeChoice[]>(() => (Array.isArray(employees) ? employees : [])
    .filter(employee => Boolean(employee && normalizeEmployeeId(employee.id)))
    .map(employee => ({ ...employee, id: normalizeEmployeeId(employee.id) })), [employees]);
  const normalizedSelectedIds = Array.isArray(selectedIds)
    ? Array.from(new Set(selectedIds.map(normalizeEmployeeId).filter(Boolean)))
    : [];
  const matchingEmployees = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return query
      ? normalizedEmployees.filter(employee => getEmployeeSearchValues(employee)
          .some(value => value.toLocaleLowerCase().includes(query)))
      : normalizedEmployees;
  }, [normalizedEmployees, search]);
  const visibleEmployees = matchingEmployees.slice(0, MAX_VISIBLE_MATCHES);
  const employeeById = useMemo(
    () => new Map<string, NormalizedEmployeeChoice>(normalizedEmployees.map(employee => [employee.id, employee])),
    [normalizedEmployees],
  );
  const selectedEmployees = normalizedSelectedIds
    .map(id => employeeById.get(id))
    .filter((employee): employee is NormalizedEmployeeChoice => Boolean(employee));

  const toggleEmployee = (rawEmployeeId: string | number) => {
    const employeeId = normalizeEmployeeId(rawEmployeeId);
    if (!employeeId) return;
    if (normalizedSelectedIds.includes(employeeId)) {
      onChange(normalizedSelectedIds.filter(id => id !== employeeId));
    } else if (normalizedSelectedIds.length < MAX_SELECTED_EMPLOYEES) {
      onChange([...normalizedSelectedIds, employeeId]);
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
              disabled={disabled || loading || normalizedEmployees.length === 0}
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
                    const selected = normalizedSelectedIds.includes(employee.id);
                    const fullName = getEmployeeName(employee);
                    const employeeDetails = [
                      normalizeEmployeeText(employee.employeeCode ?? employee.employeeId),
                      normalizeEmployeeText(employee.email),
                      normalizeEmployeeText(employee.departmentDetails?.name ?? employee.department),
                    ].filter(Boolean).join(" · ");
                    return (
                      <CommandItem
                        key={employee.id}
                        value={employee.id}
                        // Resolve selection from the rendered row itself. This
                        // avoids relying on cmdk's transformed value on mobile
                        // touch paths while retaining keyboard selection.
                        onSelect={() => toggleEmployee(employee.id)}
                        disabled={!selected && normalizedSelectedIds.length >= MAX_SELECTED_EMPLOYEES}
                      >
                        <Check className={`h-4 w-4 ${selected ? "opacity-100" : "opacity-0"}`} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{fullName}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {employeeDetails}
                          </span>
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
                {matchingEmployees.length > MAX_VISIBLE_MATCHES && (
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
            const employeeId = normalizeEmployeeId(employee.id);
            const fullName = getEmployeeName(employee);
            return (
              <li key={employeeId}>
                <Badge variant="secondary" className="gap-1 py-1 pe-1">
                  <span>{fullName}</span>
                  <button
                    type="button"
                    className="ms-1 rounded-full p-0.5 hover:bg-background/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`${t("Remove employee")} ${fullName}`}
                    onClick={() => toggleEmployee(employeeId)}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
      {normalizedSelectedIds.length >= MAX_SELECTED_EMPLOYEES && (
        <p className="text-xs text-muted-foreground">{t("You can select up to 25 employees per request.")}</p>
      )}
    </div>
  );
}
