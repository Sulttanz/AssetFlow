import { formatDateDisplay } from "@/lib/date-utils";
import { useState, useMemo, useEffect } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import Header from "@/components/layout/header";
import EmployeeForm from "@/components/employees/employee-form";
import EmployeeOffboardingDialog from "@/components/employees/employee-offboarding-dialog";
import { Archive, Edit, Eye, Upload, UserCheck, UserX, Users } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import type { EmployeeWithDetails } from "@shared/schema";
import { useLocation } from "wouter";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";

const ITEMS_PER_PAGE = 10;

type BulkArchiveResult = {
  requested: number;
  archivedCount: number;
  skippedCount: number;
  archived: Array<{ id: string; employeeId: string | null; name: string; archivedDate: string }>;
  skipped: Array<{ id: string; employeeId: string | null; name: string; reason: string }>;
  missingCount: number;
};

function isEmployeeHistory(employee: EmployeeWithDetails) {
  const status = (employee.status ?? "").trim().toLowerCase();
  const extra = employee as EmployeeWithDetails & { archivedAt?: string | null; deletedAt?: string | null; reactivatedAt?: string | null; isArchived?: boolean; isDeleted?: boolean };
  if (status === "active" && extra.reactivatedAt) return false;
  return status !== "active" || Boolean(employee.offboardedDate) || Boolean(extra.archivedAt || extra.deletedAt || extra.isArchived || extra.isDeleted);
}

function employeeStatusLabel(employee: EmployeeWithDetails, t: (text: string) => string) {
  const status = (employee.status ?? "").trim().toLowerCase();
  if (status === "active" && isEmployeeHistory(employee)) return t("Offboarded");
  if (status === "offboarding") return t("Offboarding");
  if (status === "disabled") return employee.offboardedDate ? t("Offboarded") : t("Disabled");
  if (status === "archived" || status === "deleted") return t("Archived");
  if (status === "terminated" || status === "offboarded") return t("Offboarded");
  if (status === "inactive") return t("Inactive");
  if (status === "active") return t("Active");
  return status ? status.replace(/[_-]+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase()) : t("Inactive");
}

export default function Employees() {
  const { user } = useAuth();
  const { t } = useLanguage();
  const [, navigate] = useLocation();
  const canManageEmployees = !!user?.permissions?.includes("employee_update");
  const canDeleteEmployees = !!user?.permissions?.includes("employee_delete");
  const canApproveOffboarding = canManageEmployees || !!user?.permissions?.includes("offboarding_approve");
  const canForceArchive = canDeleteEmployees || !!user?.permissions?.includes("offboarding_approve") || !!user?.permissions?.includes("system_admin");
  const [searchQuery, setSearchQuery] = useState(() => new URLSearchParams(window.location.search).get("search") ?? "");
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeWithDetails | null>(null);
  const [viewedEmployee, setViewedEmployee] = useState<EmployeeWithDetails | null>(null);
  const [offboardingEmployee, setOffboardingEmployee] = useState<EmployeeWithDetails | null>(null);
  const [reactivationEmployee, setReactivationEmployee] = useState<EmployeeWithDetails | null>(null);
  const [reactivationReason, setReactivationReason] = useState("");
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isOffboardingOpen, setIsOffboardingOpen] = useState(false);
  const [isReactivationOpen, setIsReactivationOpen] = useState(false);
  const [employeeView, setEmployeeView] = useState<"active" | "disabled">(() =>
    new URLSearchParams(window.location.search).get("view") === "disabled" ? "disabled" : "active");
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<string>>(new Set());
  const [isBulkDeleteConfirmOpen, setIsBulkDeleteConfirmOpen] = useState(false);
  const [bulkDeleteResult, setBulkDeleteResult] = useState<BulkArchiveResult | null>(null);
  const [bulkArchiveReason, setBulkArchiveReason] = useState("");
  const [forceArchiveEmployee, setForceArchiveEmployee] = useState<EmployeeWithDetails | null>(null);
  const [forceArchiveReason, setForceArchiveReason] = useState("");
  const [isForceArchiveOpen, setIsForceArchiveOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const { toast } = useToast();

  const { data: employees, isLoading } = useQuery<EmployeeWithDetails[]>({
    queryKey: ["/api/employees"],
  });

  const reactivateMutation = useMutation({
    mutationFn: async ({ employeeId, reason }: { employeeId: string; reason: string }) =>
      apiRequest("POST", `/api/employees/${employeeId}/reactivate`, { reason }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/employees"] });
      queryClient.invalidateQueries({ queryKey: ["/api/managers"] });
      setIsReactivationOpen(false);
      setReactivationEmployee(null);
      setReactivationReason("");
      setEmployeeView("active");
      setCurrentPage(1);
      toast({ title: "Employee reactivated", description: "Any associated application account must be enabled separately." });
    },
    onError: (error: Error) => toast({
      title: "Could not reactivate employee",
      description: error.message,
      variant: "destructive",
    }),
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (employeeIds: string[]) => {
      const response = await apiRequest("POST", "/api/employees/bulk-delete", { employeeIds, reason: bulkArchiveReason });
      return response.json() as Promise<BulkArchiveResult>;
    },
    onSuccess: result => {
      queryClient.invalidateQueries({ queryKey: ["/api/employees"] });
      queryClient.invalidateQueries({ queryKey: ["/api/managers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/assets"] });
      setSelectedEmployeeIds(new Set());
      setIsBulkDeleteConfirmOpen(false);
      setBulkArchiveReason("");
      setBulkDeleteResult(result);
      setEmployeeView("disabled");
      setCurrentPage(1);
      toast({
        title: `${result.archivedCount} employee${result.archivedCount === 1 ? "" : "s"} archived`,
        description: result.skippedCount
          ? `${result.skippedCount} employee${result.skippedCount === 1 ? " was" : "s were"} already in history or could not be found.`
          : "Their accounts and historical links remain intact.",
        variant: result.archivedCount === 0 && result.skippedCount > 0 ? "destructive" : "default",
      });
    },
    onError: (error: Error) => toast({
      title: "Could not archive employees",
      description: error.message,
      variant: "destructive",
    }),
  });

  const forceArchiveMutation = useMutation({
    mutationFn: async ({ employeeId, reason }: { employeeId: string; reason: string }) =>
      apiRequest("POST", `/api/employees/${employeeId}/offboarding/force-archive`, { reason }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/employees"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/managers"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/dashboard/executive"] }),
      ]);
      setIsForceArchiveOpen(false);
      setForceArchiveEmployee(null);
      setForceArchiveReason("");
      setIsOffboardingOpen(false);
      setEmployeeView("disabled");
      setCurrentPage(1);
      toast({ title: t("Employee archived"), description: t("The checklist was bypassed with your recorded justification.") });
    },
    onError: (error: Error) => toast({ title: t("Could not archive employee"), description: error.message, variant: "destructive" }),
  });

  const scopedEmployees = employees?.filter(employee =>
    employeeView === "disabled" ? isEmployeeHistory(employee) : !isEmployeeHistory(employee),
  ) ?? [];
  const filteredEmployees = scopedEmployees.filter(employee => {
    const searchLower = searchQuery.toLowerCase();
    const departmentName = employee.departmentDetails?.name || employee.department || '';
    const locationName = employee.locationDetails?.name || '';
    return (
      employee.firstName.toLowerCase().includes(searchLower) ||
      employee.lastName.toLowerCase().includes(searchLower) ||
      (employee.employeeId ?? "").toLowerCase().includes(searchLower) ||
      (employee.email ?? "").toLowerCase().includes(searchLower) ||
      departmentName.toLowerCase().includes(searchLower) ||
      employee.position.toLowerCase().includes(searchLower) ||
      locationName.toLowerCase().includes(searchLower)
    );
  });

  // Pagination calculations
  const totalPages = useMemo(() => {
    return Math.ceil((filteredEmployees?.length || 0) / ITEMS_PER_PAGE);
  }, [filteredEmployees]);

  const paginatedEmployees = useMemo(() => {
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    return filteredEmployees?.slice(startIndex, endIndex) || [];
  }, [filteredEmployees, currentPage]);

  // Reset to page 1 when search changes
  useEffect(() => {
    setCurrentPage(1);
    setSelectedEmployeeIds(new Set());
  }, [searchQuery, employeeView]);

  const allFilteredSelected = filteredEmployees.length > 0 &&
    filteredEmployees.every(employee => selectedEmployeeIds.has(employee.id));
  const someFilteredSelected = filteredEmployees.some(employee => selectedEmployeeIds.has(employee.id));
  const toggleAllFiltered = (checked: boolean) => {
    setSelectedEmployeeIds(current => {
      const next = new Set(current);
      if (checked) filteredEmployees.forEach(employee => next.add(employee.id));
      else filteredEmployees.forEach(employee => next.delete(employee.id));
      return next;
    });
  };
  const toggleEmployeeSelection = (employeeId: string, checked: boolean) => {
    setSelectedEmployeeIds(current => {
      const next = new Set(current);
      if (checked) next.add(employeeId);
      else next.delete(employeeId);
      return next;
    });
  };

  // Clamp currentPage to valid range when total pages changes
  useEffect(() => {
    if (currentPage > totalPages && totalPages > 0) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const handleAddEmployee = () => {
    setSelectedEmployee(null);
    setIsFormOpen(true);
  };

  const handleEditEmployee = (employee: EmployeeWithDetails) => {
    setSelectedEmployee(employee);
    setIsFormOpen(true);
  };

  const handleViewEmployee = (employee: EmployeeWithDetails) => setViewedEmployee(employee);

  const handleOffboardEmployee = (employee: EmployeeWithDetails) => {
    setOffboardingEmployee(employee);
    setIsOffboardingOpen(true);
  };

  const handleLifecycleStatusChange = (employee: EmployeeWithDetails, status: "active" | "offboarding" | "archived") => {
    setIsFormOpen(false);
    if (status === "offboarding" || (status === "archived" && employee.status.trim().toLowerCase() === "offboarding")) {
      handleOffboardEmployee(employee);
    } else if (status === "active") {
      handleReactivateEmployee(employee);
    } else {
      setForceArchiveEmployee(employee);
      setForceArchiveReason("");
      setIsForceArchiveOpen(true);
    }
  };

  const handleReactivateEmployee = (employee: EmployeeWithDetails) => {
    setReactivationEmployee(employee);
    setReactivationReason("");
    setIsReactivationOpen(true);
  };

  const handleFormSuccess = () => {
    setIsFormOpen(false);
    setSelectedEmployee(null);
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <Header
        title="Employees"
        description="Manage employee database and contact information"
        onAddClick={canManageEmployees ? handleAddEmployee : undefined}
        addButtonText="Add Employee"
        showAddButton={canManageEmployees}
        searchPlaceholder="Search employees..."
        onSearch={setSearchQuery}
      >
        {canManageEmployees && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full gap-2 sm:w-auto"
            onClick={() => navigate("/import?module=employees")}
            data-testid="button-import-employees"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            Import Employees
          </Button>
        )}
      </Header>

      <main className="min-w-0 p-3 sm:p-4 md:p-6" data-testid="employees-content">
        <Card>
          <CardContent className="p-3 sm:p-6">
            <Tabs
              value={employeeView}
              onValueChange={value => {
                setEmployeeView(value as "active" | "disabled");
                setCurrentPage(1);
              }}
            >
              <TabsList className="grid h-auto w-full max-w-xl grid-cols-2 gap-1 p-1">
                <TabsTrigger value="active" className="h-auto min-h-10 gap-1 whitespace-normal px-2 py-2 text-xs sm:gap-2 sm:text-sm">
                  Active Employees <Badge variant="secondary">{employees?.filter(employee => !isEmployeeHistory(employee)).length ?? 0}</Badge>
                </TabsTrigger>
                <TabsTrigger value="disabled" className="h-auto min-h-10 gap-1 whitespace-normal px-2 py-2 text-xs sm:gap-2 sm:text-sm">
                  Disabled / Offboarding History <Badge variant="secondary">{employees?.filter(isEmployeeHistory).length ?? 0}</Badge>
                </TabsTrigger>
              </TabsList>
              <TabsContent value={employeeView} className="mt-4">
            {canForceArchive && employeeView === "active" && selectedEmployeeIds.size > 0 && (
              <div className="mb-3 flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-sm font-medium">
                  {selectedEmployeeIds.size} employee{selectedEmployeeIds.size === 1 ? "" : "s"} selected
                  <span className="ms-2 font-normal text-muted-foreground">Selection includes all filtered results.</span>
                </div>
                <Button
                  type="button"
                  variant="destructive"
                  className="min-h-11 w-full gap-2 sm:w-auto"
                  disabled={bulkDeleteMutation.isPending}
                  onClick={() => setIsBulkDeleteConfirmOpen(true)}
                >
                  <Archive className="h-4 w-4" aria-hidden="true" />
                  {t("Force Archive Selected")}
                </Button>
              </div>
            )}
            {isLoading ? (
              <div className="space-y-4">
                {[...Array(5)].map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : (
              <div className="w-full overflow-hidden">
                <Table className="w-full table-fixed">
                  <TableHeader>
                    <TableRow className="h-9">
                      {canForceArchive && <TableHead className="w-[5%] px-2 py-2">
                        <Checkbox
                          aria-label="Select all filtered employees"
                          checked={allFilteredSelected ? true : someFilteredSelected ? "indeterminate" : false}
                          onCheckedChange={checked => toggleAllFiltered(checked === true)}
                        />
                      </TableHead>}
                      <TableHead className="w-[16%] px-2 py-2">Employee ID</TableHead>
                      <TableHead className="w-[14%] px-2 py-2">Name</TableHead>
                      <TableHead className="w-[21%] px-2 py-2">Email</TableHead>
                      <TableHead className="w-[16%] px-2 py-2">Department</TableHead>
                      <TableHead className="w-[10%] px-2 py-2">Status</TableHead>
                      <TableHead className="w-[23%] px-2 py-2 text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedEmployees.length > 0 ? paginatedEmployees.map((employee) => (
                      <TableRow
                        key={employee.id}
                        className="cursor-pointer hover:bg-muted/30 focus-within:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        data-testid={`employee-row-${employee.id}`}
                        tabIndex={0}
                        aria-label={`View details for ${employee.firstName} ${employee.lastName}`}
                        onKeyDown={event => {
                          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                          event.preventDefault();
                          handleViewEmployee(employee);
                        }}
                        onClick={() => handleViewEmployee(employee)}
                      >
                        {canForceArchive && <TableCell
                          className="px-2 py-1.5"
                          onClick={event => event.stopPropagation()}
                        >
                          <Checkbox
                            aria-label={`Select ${employee.firstName} ${employee.lastName}`}
                            checked={selectedEmployeeIds.has(employee.id)}
                            onCheckedChange={checked => toggleEmployeeSelection(employee.id, checked === true)}
                          />
                        </TableCell>}
                        <TableCell
                          className="break-all px-2 py-1.5 text-xs font-medium md:whitespace-nowrap"
                          data-testid={`employee-id-${employee.id}`}
                          title={employee.employeeId ?? undefined}
                        >
                          {employee.employeeId || "-"}
                        </TableCell>
                        <TableCell
                          className="min-w-0 break-words px-2 py-1.5 font-medium md:truncate md:whitespace-nowrap"
                          data-testid={`employee-name-${employee.id}`}
                          title={`${employee.firstName} ${employee.lastName}`}
                        >
                          <span>{employee.firstName} {employee.lastName}</span>
                          <span className="mt-0.5 block break-words text-xs font-normal text-muted-foreground md:hidden">{employee.position}</span>
                        </TableCell>
                        <TableCell className="min-w-0 break-words px-2 py-1.5 md:truncate md:whitespace-nowrap" title={employee.email ?? undefined}>{employee.email || "—"}</TableCell>
                        <TableCell className="min-w-0 break-words px-2 py-1.5 md:truncate md:whitespace-nowrap" data-testid={`employee-department-${employee.id}`} title={employee.departmentDetails?.name || employee.department || undefined}>
                          {employee.departmentDetails?.name || employee.department || "-"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-2 py-1.5">
                          {isEmployeeHistory(employee) ? (
                            <div className="grid justify-items-start gap-1">
                          <Badge
                            variant="secondary"
                              title={`${employeeStatusLabel(employee, t)}${employee.offboardedDate ? ` · ${formatDateDisplay(employee.offboardedDate)}` : ""}${employee.offboardedReason ? ` · ${employee.offboardedReason}` : ""}`}
                          >
                            {employeeStatusLabel(employee, t)}
                          </Badge>
                              <span className="text-xs text-muted-foreground">
                                {employee.offboardedDate ? `Since ${formatDateDisplay(employee.offboardedDate)}` : "Date not recorded"}
                              </span>
                            </div>
                          ) : <Badge variant="default">{t("Active")}</Badge>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-2 py-1.5" onClick={event => event.stopPropagation()}>
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 w-8 p-0 2xl:w-auto 2xl:px-2"
                              aria-label={`View ${employee.firstName} ${employee.lastName}`}
                              title="View employee details"
                              onClick={() => handleViewEmployee(employee)}
                              data-testid={`view-employee-${employee.id}`}
                            >
                              <Eye className="h-3.5 w-3.5 2xl:mr-1" /><span className="hidden 2xl:inline">View</span>
                            </Button>
                            {canManageEmployees && <Button
                              variant="outline"
                              size="sm"
                              className="h-8 w-8 p-0 2xl:w-auto 2xl:px-2"
                              aria-label={`Edit ${employee.firstName} ${employee.lastName}`}
                              title="Edit Employee"
                              onClick={() => handleEditEmployee(employee)}
                              data-testid={`edit-employee-${employee.id}`}
                            >
                              <Edit className="h-3.5 w-3.5 2xl:mr-1" /><span className="hidden 2xl:inline">Edit</span>
                            </Button>}
                            {canApproveOffboarding && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 w-8 p-0 2xl:w-auto 2xl:px-2"
                                aria-label={`${t(employee.status === "offboarding" ? "Resume" : "Start")} offboarding checklist for ${employee.firstName} ${employee.lastName}`}
                                title={t(employee.status === "offboarding" ? "Resume Offboarding Checklist" : "Start / Resume Offboarding Checklist")}
                                onClick={() => handleOffboardEmployee(employee)}
                                data-testid={`offboard-employee-${employee.id}`}
                              >
                                <UserX className="h-3.5 w-3.5 2xl:mr-1" /><span className="hidden 2xl:inline">{employee.status === "offboarding" ? t("Resume checklist") : t("Offboarding checklist")}</span>
                              </Button>
                            )}
                            {isEmployeeHistory(employee) && employee.status !== "offboarding" && canManageEmployees && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 w-8 p-0 2xl:w-auto 2xl:px-2"
                                aria-label={`Reactivate ${employee.firstName} ${employee.lastName}`}
                                title="Reactivate"
                                onClick={() => handleReactivateEmployee(employee)}
                                data-testid={`reactivate-employee-${employee.id}`}
                              >
                                <UserCheck className="h-3.5 w-3.5 2xl:mr-1" /><span className="hidden 2xl:inline">Reactivate</span>
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )) : (
                      <TableRow>
                        <TableCell colSpan={canForceArchive ? 7 : 6} className="px-2 py-6 text-center">
                          <div className="text-muted-foreground">
                            <Users className="mx-auto h-12 w-12 mb-4" />
                            <p>No employees found</p>
                            <p className="text-sm">Add your first employee to get started</p>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            )}

            {/* Pagination */}
            {!isLoading && filteredEmployees && filteredEmployees.length > 0 && (
              <div className="mt-4 flex flex-col items-start justify-between gap-3 border-t px-2 py-4 sm:flex-row sm:items-center">
                <div className="text-sm text-muted-foreground">
                  Showing <span className="font-medium">{((currentPage - 1) * ITEMS_PER_PAGE) + 1}</span> to{" "}
                  <span className="font-medium">{Math.min(currentPage * ITEMS_PER_PAGE, filteredEmployees.length)}</span> of{" "}
                  <span className="font-medium">{filteredEmployees.length}</span> employees
                </div>
                
                <Pagination>
                  <PaginationContent className="flex-wrap justify-center">
                    <PaginationItem>
                      <PaginationPrevious 
                        onClick={() => currentPage > 1 && setCurrentPage(currentPage - 1)}
                        className={currentPage === 1 ? "pointer-events-none opacity-50" : "cursor-pointer"}
                      />
                    </PaginationItem>
                    
                    {[...Array(totalPages)].map((_, i) => {
                      const page = i + 1;
                      if (page === 1 || page === totalPages || (page >= currentPage - 1 && page <= currentPage + 1)) {
                        return (
                          <PaginationItem key={page}>
                            <PaginationLink
                              onClick={() => setCurrentPage(page)}
                              isActive={currentPage === page}
                              className="cursor-pointer"
                            >
                              {page}
                            </PaginationLink>
                          </PaginationItem>
                        );
                      } else if (page === currentPage - 2 || page === currentPage + 2) {
                        return <PaginationItem key={page}><span className="px-2">...</span></PaginationItem>;
                      }
                      return null;
                    })}
                    
                    <PaginationItem>
                      <PaginationNext 
                        onClick={() => currentPage < totalPages && setCurrentPage(currentPage + 1)}
                        className={currentPage === totalPages ? "pointer-events-none opacity-50" : "cursor-pointer"}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              </div>
            )}
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>

        <Dialog open={Boolean(viewedEmployee)} onOpenChange={open => { if (!open) setViewedEmployee(null); }}>
          <DialogContent className="max-h-[90dvh] w-[calc(100vw-2rem)] max-w-xl overflow-y-auto" data-testid="employee-details-dialog">
            <DialogHeader>
              <DialogTitle>
                {viewedEmployee ? `${viewedEmployee.firstName} ${viewedEmployee.lastName}` : "Employee details"}
              </DialogTitle>
              <DialogDescription>Employee directory details and current lifecycle status.</DialogDescription>
            </DialogHeader>
            {viewedEmployee && (
              <dl className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-4 text-sm sm:grid-cols-2">
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Employee ID</dt><dd className="mt-1 break-all font-medium">{viewedEmployee.employeeId || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Status</dt><dd className="mt-1"><Badge variant={isEmployeeHistory(viewedEmployee) ? "secondary" : "default"}>{employeeStatusLabel(viewedEmployee, t)}</Badge></dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Email</dt><dd className="mt-1 break-words">{viewedEmployee.email || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Mobile</dt><dd className="mt-1 break-words">{viewedEmployee.mobile || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Phone</dt><dd className="mt-1 break-words">{viewedEmployee.phone || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Department</dt><dd className="mt-1 break-words">{viewedEmployee.departmentDetails?.name || viewedEmployee.department || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Job title</dt><dd className="mt-1 break-words">{viewedEmployee.position || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Location</dt><dd className="mt-1 break-words">{viewedEmployee.locationDetails?.name || "—"}</dd></div>
                <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Start date</dt><dd className="mt-1">{viewedEmployee.startDate ? formatDateDisplay(viewedEmployee.startDate) : "—"}</dd></div>
                {isEmployeeHistory(viewedEmployee) && <div className="min-w-0 sm:col-span-2"><dt className="text-xs font-medium text-muted-foreground">{t("Offboarding / archive history")}</dt><dd className="mt-1 break-words">{[
                  viewedEmployee.offboardedDate ? formatDateDisplay(viewedEmployee.offboardedDate) : null,
                  viewedEmployee.offboardedReason,
                  viewedEmployee.archiveReason && viewedEmployee.archiveReason !== viewedEmployee.offboardedReason ? viewedEmployee.archiveReason : null,
                  viewedEmployee.offboardingStartedAt ? `${t("Checklist started")}: ${formatDateDisplay(viewedEmployee.offboardingStartedAt)}` : null,
                  viewedEmployee.offboardingCompletedAt ? `${t("Checklist completed")}: ${formatDateDisplay(viewedEmployee.offboardingCompletedAt)}` : null,
                  viewedEmployee.archivedAt ? `${t("Archived")}: ${formatDateDisplay(viewedEmployee.archivedAt)}` : null,
                ].filter(Boolean).join(" · ") || "Date or details not recorded"}</dd></div>}
              </dl>
            )}
            <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setViewedEmployee(null)}>Close</Button>
              {canApproveOffboarding && viewedEmployee && <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => { const employee = viewedEmployee; setViewedEmployee(null); handleOffboardEmployee(employee); }}
              >
                <UserX className="mr-2 h-4 w-4" />{viewedEmployee.status === "offboarding" ? t("Resume Offboarding Checklist") : t("Start / Resume Offboarding Checklist")}
              </Button>}
              {canManageEmployees && viewedEmployee && isEmployeeHistory(viewedEmployee) && viewedEmployee.status !== "offboarding" && <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => { const employee = viewedEmployee; setViewedEmployee(null); handleReactivateEmployee(employee); }}
              >
                <UserCheck className="mr-2 h-4 w-4" />{t("Restore to active")}
              </Button>}
              {canForceArchive && viewedEmployee && viewedEmployee.status !== "archived" && <Button
                type="button"
                variant="destructive"
                className="w-full sm:w-auto"
                onClick={() => { setForceArchiveEmployee(viewedEmployee); setForceArchiveReason(""); setIsForceArchiveOpen(true); setViewedEmployee(null); }}
              >
                <Archive className="mr-2 h-4 w-4" />{t("Force Archive")}
              </Button>}
              {canManageEmployees && viewedEmployee && <Button type="button" className="w-full sm:w-auto" onClick={() => { const employee = viewedEmployee; setViewedEmployee(null); handleEditEmployee(employee); }}><Edit className="mr-2 h-4 w-4" />Edit employee</Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Employee Form Dialog */}
        <Dialog open={isFormOpen} onOpenChange={setIsFormOpen}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] max-w-4xl overflow-y-auto" data-testid="employee-form-dialog">
            <DialogHeader>
              <DialogTitle>
                {selectedEmployee ? "Edit Employee" : "Add New Employee"}
              </DialogTitle>
            </DialogHeader>
            <EmployeeForm
              key={selectedEmployee?.id ?? "new"}
              employee={selectedEmployee}
              onSuccess={handleFormSuccess}
              onCancel={() => setIsFormOpen(false)}
              onLifecycleStatusChange={status => selectedEmployee && handleLifecycleStatusChange(selectedEmployee, status)}
            />
          </DialogContent>
        </Dialog>
        <Dialog
          open={isReactivationOpen}
          onOpenChange={open => {
            setIsReactivationOpen(open);
            if (!open) {
              setReactivationEmployee(null);
              setReactivationReason("");
            }
          }}
        >
        <DialogContent aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>Reactivate {reactivationEmployee ? `${reactivationEmployee.firstName} ${reactivationEmployee.lastName}` : "Employee"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                 This returns the employee to the active roster while preserving previous offboarding dates and reasons. Any application account must be re-enabled separately.
              </p>
              <div className="space-y-2">
                <Label htmlFor="reactivation-reason">{t("Reactivation reason")}</Label>
                <Textarea
                  id="reactivation-reason"
                  value={reactivationReason}
                  onChange={event => setReactivationReason(event.target.value)}
                  maxLength={1000}
                  rows={3}
                  placeholder={t("Record why this employee is returning")}
                  required
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setIsReactivationOpen(false)}>{t("Cancel")}</Button>
              <Button
                onClick={() => reactivationEmployee && reactivateMutation.mutate({
                  employeeId: reactivationEmployee.id,
                  reason: reactivationReason,
                })}
                disabled={!reactivationEmployee || reactivationReason.trim().length < 3 || reactivateMutation.isPending}
              >
                {reactivateMutation.isPending ? t("Reactivating…") : t("Reactivate Employee")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <EmployeeOffboardingDialog
          employee={offboardingEmployee}
          open={isOffboardingOpen}
          onOpenChange={setIsOffboardingOpen}
          canForceArchive={canForceArchive}
          onForceArchive={() => {
            if (!offboardingEmployee) return;
            setIsOffboardingOpen(false);
            setForceArchiveEmployee(offboardingEmployee);
            setForceArchiveReason("");
            setIsForceArchiveOpen(true);
          }}
          onManageAccess={() => {
            setIsOffboardingOpen(false);
            if (offboardingEmployee) navigate(`/access-governance?employeeId=${encodeURIComponent(offboardingEmployee.id)}`);
          }}
          onComplete={() => {
            setIsOffboardingOpen(false);
            setOffboardingEmployee(null);
            setEmployeeView("disabled");
            setCurrentPage(1);
          }}
        />
        <Dialog open={isBulkDeleteConfirmOpen} onOpenChange={setIsBulkDeleteConfirmOpen}>
          <DialogContent className="w-[calc(100vw-2rem)] max-w-lg">
            <DialogHeader>
              <DialogTitle>{t("Force archive selected employees?")}</DialogTitle>
              <DialogDescription>
                {t("This bypasses the clearance checklist. Employee records, accounts, custody, tickets, and audit links remain intact. A written justification is required and recorded.")}
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-48 overflow-y-auto rounded-md border p-3 text-sm">
              <p className="mb-2 font-medium">{selectedEmployeeIds.size} {t("selected")}</p>
              <ul className="list-inside list-disc space-y-1 text-muted-foreground">
                {filteredEmployees.filter(employee => selectedEmployeeIds.has(employee.id)).slice(0, 10).map(employee => (
                  <li key={employee.id} className="break-words">
                    {employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}
                  </li>
                ))}
                {selectedEmployeeIds.size > 10 && <li>and {selectedEmployeeIds.size - 10} more</li>}
              </ul>
            </div>
            <div className="space-y-2">
              <Label htmlFor="bulk-archive-reason">{t("Force-archive justification")}</Label>
              <Textarea
                id="bulk-archive-reason"
                value={bulkArchiveReason}
                onChange={event => setBulkArchiveReason(event.target.value)}
                maxLength={2000}
                rows={3}
                placeholder={t("Explain why selected employees must be archived without clearance.")}
              />
            </div>
            <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => { setIsBulkDeleteConfirmOpen(false); setBulkArchiveReason(""); }}>
                {t("Cancel")}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                disabled={bulkDeleteMutation.isPending || selectedEmployeeIds.size === 0 || bulkArchiveReason.trim().length < 5}
                onClick={() => bulkDeleteMutation.mutate(Array.from(selectedEmployeeIds))}
              >
                {bulkDeleteMutation.isPending ? t("Archiving employees…") : t("Confirm Force Archive")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={isForceArchiveOpen} onOpenChange={open => {
          setIsForceArchiveOpen(open);
          if (!open) { setForceArchiveEmployee(null); setForceArchiveReason(""); }
        }}>
          <DialogContent className="w-[calc(100vw-2rem)] max-w-lg">
            <DialogHeader>
              <DialogTitle>{t("Force Archive Without Checklist")}</DialogTitle>
              <DialogDescription>{t("This bypasses clearance checks but preserves employee records and linked data. A written justification will be audited.")}</DialogDescription>
            </DialogHeader>
            <p className="text-sm font-medium">
              {forceArchiveEmployee ? `${forceArchiveEmployee.firstName} ${forceArchiveEmployee.lastName}` : ""}
            </p>
            <div className="space-y-2">
              <Label htmlFor="force-archive-reason">{t("Written justification")}</Label>
              <Textarea
                id="force-archive-reason"
                value={forceArchiveReason}
                onChange={event => setForceArchiveReason(event.target.value)}
                maxLength={2000}
                rows={4}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIsForceArchiveOpen(false)}>{t("Cancel")}</Button>
              <Button
                type="button"
                variant="destructive"
                disabled={!forceArchiveEmployee || forceArchiveReason.trim().length < 5 || forceArchiveMutation.isPending}
                onClick={() => forceArchiveEmployee && forceArchiveMutation.mutate({ employeeId: forceArchiveEmployee.id, reason: forceArchiveReason })}
              >{forceArchiveMutation.isPending ? t("Archiving…") : t("Force Archive")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={Boolean(bulkDeleteResult)} onOpenChange={open => { if (!open) setBulkDeleteResult(null); }}>
          <DialogContent className="w-[calc(100vw-2rem)] max-w-2xl">
            <DialogHeader>
              <DialogTitle>Employee archive results</DialogTitle>
              <DialogDescription>
                {bulkDeleteResult?.archivedCount ?? 0} archived · {bulkDeleteResult?.skippedCount ?? 0} already in history or not found.
              </DialogDescription>
            </DialogHeader>
            {bulkDeleteResult?.archived.length ? (
              <div className="max-h-[50dvh] space-y-2 overflow-y-auto">
                <h3 className="text-sm font-semibold">Archived employees</h3>
                {bulkDeleteResult.archived.map(employee => (
                  <div key={employee.id} className="rounded-md border p-3 text-sm">
                    <p className="font-medium">{employee.name}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</p>
                    <p className="mt-1 text-muted-foreground">Archived {formatDateDisplay(employee.archivedDate)}</p>
                  </div>
                ))}
              </div>
            ) : null}
            {bulkDeleteResult?.skipped.length ? (
              <div className="max-h-[50dvh] space-y-2 overflow-y-auto">
                <h3 className="text-sm font-semibold">Not changed</h3>
                {bulkDeleteResult.skipped.map(employee => (
                  <div key={employee.id} className="rounded-md border p-3 text-sm">
                    <p className="font-medium">{employee.name}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</p>
                    <p className="mt-1 break-words text-muted-foreground">{employee.reason}</p>
                  </div>
                ))}
              </div>
            ) : null}
            <DialogFooter>
              <Button type="button" onClick={() => setBulkDeleteResult(null)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}
