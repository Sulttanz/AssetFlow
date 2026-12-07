import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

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
  status?: string | null;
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
        <Input
          value={search}
          onChange={event => setSearch(event.target.value)}
          placeholder={t("Search by name, employee code, email, or department…")}
          aria-label={t("Search employees")}
          disabled={disabled || loading}
          className="min-w-0 flex-1"
        />
        <Badge variant="secondary" aria-label={t("Selected employee count")}>
          {normalizedSelectedIds.length}/25
        </Badge>
      </div>
      <div className="max-h-56 overflow-y-auto rounded-md border" dir={direction}>
        {loading ? (
          <p className="p-3 text-sm text-muted-foreground">{t("Loading employees…")}</p>
        ) : visibleEmployees.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">{t("No employees match this search.")}</p>
        ) : (
          <ul aria-label={t("Matching employees")} className="divide-y">
            {visibleEmployees.map(employee => {
              const selected = normalizedSelectedIds.includes(employee.id);
              const fullName = getEmployeeName(employee);
              const employeeDetails = [
                normalizeEmployeeText(employee.employeeCode ?? employee.employeeId),
                normalizeEmployeeText(employee.email),
                normalizeEmployeeText(employee.departmentDetails?.name ?? employee.department),
              ].filter(Boolean).join(" · ");
              const overLimit = !selected && normalizedSelectedIds.length >= MAX_SELECTED_EMPLOYEES;
              return (
                <li key={employee.id}>
                  <label className={`flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 ${overLimit ? "cursor-not-allowed opacity-50" : "hover:bg-muted/60"}`}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={disabled || overLimit}
                      onChange={() => toggleEmployee(employee.id)}
                      aria-label={`${fullName}${employeeDetails ? `, ${employeeDetails}` : ""}`}
                      className="h-4 w-4 shrink-0 accent-primary"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{fullName}</span>
                      {employeeDetails && (
                        <span className="block truncate text-xs text-muted-foreground">{employeeDetails}</span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {matchingEmployees.length > MAX_VISIBLE_MATCHES && (
          <p className="border-t px-3 py-2 text-xs text-muted-foreground">
            {t("Showing the first 50 matches. Keep typing to narrow the list.")}
          </p>
        )}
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
