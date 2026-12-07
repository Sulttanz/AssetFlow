import { useForm } from "react-hook-form";
import { zodResolver } from "@/lib/zod-resolver";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { queryClient } from "@/lib/queryClient";
import { insertEmployeeSchema, type Employee, type Department, type Location } from "@shared/schema";
import { z } from "zod";
import { useLanguage } from "@/hooks/use-language";

const formSchema = insertEmployeeSchema.omit({
  status: true,
  offboardedDate: true,
  offboardedReason: true,
}).extend({
  employeeId: z.string().optional().transform(val => val || undefined),
  startDate: z.string().optional().transform(val => val || undefined),
  phone: z.string().optional().transform(val => val || undefined),
  mobile: z.string().optional().transform(val => val || undefined),
  department: z.string().optional().transform(val => val || undefined),
  departmentId: z.string().optional().transform(val => val || undefined),
  locationId: z.string().optional().transform(val => val || undefined),
});

type FormData = z.infer<typeof formSchema>;

interface EmployeeFormProps {
  employee?: Employee | null;
  onSuccess: () => void;
  onCancel?: () => void;
  onLifecycleStatusChange?: (status: "active" | "offboarding" | "archived") => void;
}

export default function EmployeeForm({ employee, onSuccess, onCancel, onLifecycleStatusChange }: EmployeeFormProps) {
  const { toast } = useToast();
  const { t } = useLanguage();
  const isEdit = !!employee;
  const rawStatus = (employee?.status ?? "active").trim().toLowerCase();
  const lifecycleStatus = rawStatus === "active" || rawStatus === "offboarding" ? rawStatus : "archived";

  // Fetch departments and locations for dropdowns
  const { data: departments = [] } = useQuery<Department[]>({
    queryKey: ["/api/departments"],
  });

  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      employeeId: employee?.employeeId ?? "",
      firstName: employee?.firstName || "",
      lastName: employee?.lastName || "",
      email: employee?.email || "",
      department: employee?.department || "",
      position: employee?.position || "",
      phone: employee?.phone ?? "",
      mobile: employee?.mobile ?? "",
      startDate: employee?.startDate ?? "",
      departmentId: employee?.departmentId ?? "",
      locationId: employee?.locationId ?? "",
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: FormData) => {
      const response = await apiRequest("POST", "/api/employees", data);
      return response.json();
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/employees"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/managers"] }),
      ]);
      toast({
        title: "Success",
        description: "Employee created successfully",
      });
      onSuccess();
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || "Failed to create employee",
        variant: "destructive",
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (data: FormData) => {
      const response = await apiRequest("PUT", `/api/employees/${employee!.id}`, data);
      return response.json();
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/employees"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/managers"] }),
      ]);
      toast({
        title: "Success",
        description: "Employee updated successfully",
      });
      onSuccess();
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || "Failed to update employee",
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: FormData) => {
    if (isEdit) {
      updateMutation.mutate(data);
    } else {
      createMutation.mutate(data);
    }
  };

  const isLoading = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="w-full">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6" data-testid="employee-form">
        {employee && (
          <FormItem>
            <FormLabel>{t("Lifecycle status")}</FormLabel>
            <Select
              value={lifecycleStatus}
              onValueChange={value => onLifecycleStatusChange?.(value as "active" | "offboarding" | "archived")}
            >
              <FormControl>
                <SelectTrigger aria-label={t("Lifecycle status")} data-testid="select-employee-lifecycle">
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {lifecycleStatus === "active" && <SelectItem value="active">{t("Active")}</SelectItem>}
                {lifecycleStatus === "offboarding" && <SelectItem value="offboarding">{t("Offboarding")}</SelectItem>}
                {lifecycleStatus === "archived" && <SelectItem value="archived">{t("Archived / Disabled")}</SelectItem>}
                {lifecycleStatus !== "offboarding" && <SelectItem value="offboarding">{t("Start / Resume Offboarding")}</SelectItem>}
                {lifecycleStatus === "offboarding" && <SelectItem value="archived">{t("Complete or force archive")}</SelectItem>}
                {lifecycleStatus === "archived" && <SelectItem value="active">{t("Restore to active")}</SelectItem>}
                {lifecycleStatus === "active" && <SelectItem value="archived">{t("Force archive with justification")}</SelectItem>}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("Status changes open the required clearance or justification workflow; they do not bypass the audit trail.")}
            </p>
          </FormItem>
        )}
        <FormField
          control={form.control}
          name="employeeId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Employee ID</FormLabel>
              <FormControl>
                <Input placeholder="Enter employee ID" {...field} data-testid="input-employee-id" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="firstName"
            render={({ field }) => (
              <FormItem>
                <FormLabel>First Name</FormLabel>
                <FormControl>
                  <Input placeholder="Enter first name" {...field} data-testid="input-firstname" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="lastName"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Last Name</FormLabel>
                <FormControl>
                  <Input placeholder="Enter last name" {...field} data-testid="input-lastname" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Email (optional)</FormLabel>
              <FormControl>
                <Input type="email" placeholder="Email address (optional)" {...field} value={field.value ?? ""} data-testid="input-email" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="departmentId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Department</FormLabel>
                <Select 
                  onValueChange={(value) => {
                    const finalValue = value === 'none' ? '' : value;
                    field.onChange(finalValue);
                    // Update legacy department field for backward compatibility
                    const selectedDept = departments.find(d => d.id === finalValue);
                    form.setValue('department', selectedDept?.name ?? '');
                  }} 
                  value={field.value || 'none'} 
                  data-testid="select-department"
                >
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select department" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="none" data-testid="option-department-none">No Department</SelectItem>
                    {departments.map((dept) => (
                      <SelectItem key={dept.id} value={dept.id} data-testid={`option-department-${dept.id}`}>
                        {dept.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="locationId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Location</FormLabel>
                <Select onValueChange={(value) => {
                    const finalValue = value === 'none' ? '' : value;
                    field.onChange(finalValue);
                  }} value={field.value || 'none'} data-testid="select-location">
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select location" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="none" data-testid="option-location-none">No Location</SelectItem>
                    {locations.map((location) => (
                      <SelectItem key={location.id} value={location.id} data-testid={`option-location-${location.id}`}>
                        {location.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="position"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Position</FormLabel>
              <FormControl>
                <Input placeholder="Enter position" {...field} data-testid="input-position" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="phone"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Phone</FormLabel>
                <FormControl>
                  <Input placeholder="Enter phone number" {...field} data-testid="input-phone" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="mobile"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Mobile</FormLabel>
                <FormControl>
                  <Input placeholder="Enter mobile number" {...field} data-testid="input-mobile" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="startDate"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Start Date</FormLabel>
              <FormControl>
                <Input type="date" {...field} data-testid="input-start-date" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="flex justify-end space-x-2">
          <Button type="button" variant="outline" onClick={onCancel} data-testid="button-cancel">
            Cancel
          </Button>
          <Button type="submit" disabled={isLoading} data-testid="button-submit">
            {isLoading ? "Saving..." : (isEdit ? "Update Employee" : "Create Employee")}
          </Button>
        </div>
          </form>
        </Form>
    </div>
  );
}
