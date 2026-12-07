import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AccessGovernance from "./access-governance";
import { LanguageProvider } from "@/hooks/use-language";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "requester-id",
      employeeId: "employee-1",
      permissions: ["access_governance_view", "access_request_approve", "access_request_create", "access_sod_rule_manage", "access_review_certify", "access_request_revoke"],
    },
  }),
}));
vi.mock("@/components/layout/header", () => ({ default: () => null }));

beforeEach(() => {
  window.history.replaceState({}, "", "/access-governance");
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

it("restores governance filters and list requests through Back and Forward without modifying records", async () => {
  window.history.replaceState({}, "", "/access-governance?status=expiry_review&search=payroll&employeeId=employee-1&department=Finance&privilegeTier=read_only&grantType=time_bound&criticalSystem=critical&expiryAfter=2026-01-01");
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.method ?? "GET").toBe("GET");
    requested.push(String(input));
    return new Response(JSON.stringify({
      records: [], total: 0, page: 1, pageSize: 20,
      expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 0 },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: 0, staleTime: Infinity, queryFn: async () => [] },
  } });
  client.setQueryData(["/api/employees"], [{
    id: "employee-1", firstName: "Amina", lastName: "Khan", department: "Finance", status: "active",
  }]);
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  const search = screen.getByRole("textbox", { name: "Search access records" }) as HTMLInputElement;
  await waitFor(() => expect(requested.at(-1)).toContain("search=payroll"));
  expect(requested.at(-1)).toContain("status=expiry_review");
  expect(requested.at(-1)).toContain("department=Finance");
  expect(requested.at(-1)).toContain("privilegeTier=read_only");
  expect(requested.at(-1)).toContain("expiryAfter=2026-01-01");
  fireEvent.change(search, { target: { value: "ERP" } });
  expect(new URLSearchParams(window.location.search).get("search")).toBe("ERP");
  await waitFor(() => expect(requested.at(-1)).toContain("search=ERP"));
  fireEvent.change(search, { target: { value: "" } });
  expect(new URLSearchParams(window.location.search).has("search")).toBe(false);
  act(() => window.history.back());
  await waitFor(() => expect(search.value).toBe("ERP"));
  act(() => window.history.back());
  await waitFor(() => expect(search.value).toBe("payroll"));
  act(() => window.history.forward());
  await waitFor(() => expect(search.value).toBe("ERP"));
  expect(screen.getByRole("combobox", { name: "Filter by status" }).textContent).toContain("Expired / Overdue");
  client.clear();
});

it("switches directly between Access Matrix and Access Review", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes("/api/access-governance") && !url.includes("/catalog") && !url.includes("/sod-rules") && !url.includes("/revocation-checklist")
      ? { records: [], total: 0, page: 1, pageSize: 20, expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 0 } }
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: 0, staleTime: Infinity, queryFn: async () => [] },
  } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);

  await userEvent.click(await screen.findByRole("button", { name: "Access Review" }));
  expect(new URLSearchParams(window.location.search).get("view")).toBe("reviews");
  expect(await screen.findByText("Current access review")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Access matrix" }));
  expect(new URLSearchParams(window.location.search).has("view")).toBe(false);
  expect(await screen.findByText("Access matrix and active grants")).toBeTruthy();
  client.clear();
});

it("filters due reviews and bulk-selects grants for certification", async () => {
  window.history.replaceState({}, "", "/access-governance");
  const requested: Array<{ url: string; method: string }> = [];
  const records = ["grant-one", "grant-two"].map((id, index) => ({
    id,
    employeeId: `employee-${index + 1}`,
    applicationName: `Review target ${index + 1}`,
    accessType: "application",
    catalogSource: "application",
    catalogItemId: `application-${index + 1}`,
    privilegeLevel: "standard_user",
    accountUsername: null,
    businessJustification: "Annual access review",
    grantDate: "2026-01-01",
    expiresAt: null,
    status: "active",
    grantType: "permanent",
    expiryState: "active",
    criticalSystem: false,
    systemOwner: null,
    systemOwnerEmployeeIds: [],
    reviewCadence: "annual",
    reviewDue: true,
    reviewDueReason: index === 0 ? "role_or_department_changed" : null,
    nextReviewAt: "2026-01-01",
    certificationCount: 0,
    certificationTrail: [],
    sodConflicts: [],
    employee: { id: `employee-${index + 1}`, firstName: "Review", lastName: `Employee ${index + 1}`, status: "active" },
  }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requested.push({ url, method });
    if (method === "POST" && url.includes("/api/access-grants/bulk-certify")) {
      return new Response(JSON.stringify({ action: "certify", completed: ["grant-one", "grant-two"], skipped: [] }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    if (url.startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records, total: 2, page: 1, pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 2 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: Infinity, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);

  await userEvent.click(await screen.findByRole("button", { name: "Access Review" }));
  const dueToggle = await screen.findByRole("button", { name: "Due / Overdue only" });
  await userEvent.click(dueToggle);
  await waitFor(() => expect(requested.some(item => item.url.includes("reviewDueOnly=true"))).toBe(true));
  expect(screen.getByText("Role or department changed")).toBeTruthy();

  await userEvent.click(screen.getByRole("checkbox", { name: "Select all visible" }));
  expect(await screen.findByText("2 selected grants")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Certify Selected (2)" }));
  fireEvent.change(screen.getByLabelText("Certification reason"), { target: { value: "Reviewed with business owners" } });
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Certify Selected" }));
  await waitFor(() => expect(requested.some(item => item.method === "POST" && item.url.includes("/api/access-grants/bulk-certify"))).toBe(true));
  expect(await screen.findByText("Bulk action results")).toBeTruthy();
  expect(screen.getByText("All selected grants were processed.")).toBeTruthy();
  client.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
  localStorage.removeItem("assetflow-language");
  document.documentElement.dir = "ltr";
});

it("exports every matching row exactly once when started from the second display page", async () => {
  const records = Array.from({ length: 61 }, (_, index) => ({
    id: `grant-${index + 1}`, employeeId: "employee-1", applicationName: `Target ${index + 1}`,
    accessType: "application", accountUsername: index === 0 ? "amina" : null,
    privilegeLevel: "standard_user", grantType: index === 0 ? "time_bound" : "permanent",
    businessJustification: "Business access", grantDate: "2026-01-01", expiresAt: null,
    status: "active", expiryState: "active",
    ...(index === 0 ? {
      requestedBy: "Amina Requester", requestedAt: "2026-01-02T10:00:00.000Z",
      sodConflicts: [{
        existingAccessRightId: "prior-grant-9", existingSystemName: "Payroll",
        existingTier: "admin_privileged", requestedTier: "standard_user",
        ruleDescription: "Separate payroll administration duties",
      }],
      sodOverrideReason: "Temporary break-glass access with monitoring",
      approvedBy: "Amina Approver", approvedAt: "2026-01-03T10:00:00.000Z",
      approvalReason: "Manager approved",
      provisionedBy: "IT Provisioner", provisionedAt: "2026-01-04T10:00:00.000Z",
      provisioningEvidence: "=OPENURL", nextReviewAt: "2026-04-04",
      lastCertifiedBy: "Access Auditor", lastCertifiedAt: "2026-02-01T09:00:00.000Z",
       reviewCadence: "semi_annual",
       lastCertifiedRole: "System Administrator",
       lastCertificationReason: "Annual owner review completed",
        certificationCount: 4,
        certificationTrail: [{
          certifierName: "Quarterly Reviewer",
          certifierUserId: "reviewer-1",
          certifierRole: "Business Owner",
          certifiedAt: "2026-04-01T10:00:00.000Z",
          reason: "Certified Q2 access",
          nextReviewAt: "2026-07-01",
        }],
      revokedBy: "IT Provisioner", revokedAt: "2026-02-02T09:00:00.000Z",
      revocationReason: "Employee offboarding completed",
      selfFulfilledByPolicy: true,
    } : {}),
      approvalPolicyFlag: index === 1 ? "auto_approved" : index === 2 ? "self_approved" : null,
      ...(index === 1 ? { approvalReason: "Auto-approved: approval step disabled by policy" } : {}),
      ...(index === 2 ? { approvalReason: "Self-Approved (Policy Allowed): Manager delegated approval" } : {}),
    employee: { id: "employee-1", firstName: "Amina", lastName: "Admin", status: "active" },
  }));
  const exportPages: number[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const params = new URL(String(input), "http://localhost").searchParams;
    const page = Number(params.get("page") || 1);
    const pageSize = Number(params.get("pageSize") || 20);
    if (pageSize === 50) exportPages.push(page);
    return new Response(JSON.stringify({
      records: records.slice((page - 1) * pageSize, page * pageSize),
      total: records.length, page, pageSize,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  let exported: Blob | undefined;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => {
    exported = blob;
    return "blob:governance-export";
  }) });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  await screen.findByText("Target 1");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("Target 21");
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(exported).toBeTruthy());
  expect(exportPages).toEqual([1, 2]);
  const csv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(exported!);
  });
  expect(csv.trim().split("\r\n")).toHaveLength(62);
  expect(csv).toContain("\"SoD conflict details\"");
  expect(csv).toContain("\"Approved by\"");
  expect(csv).toContain("\"Approval policy flag\"");
  expect(csv).toContain("\"Fulfillment policy flag\"");
  expect(csv).toContain("\"Review cadence\"");
  expect(csv).toContain("\"Last certifier role\"");
  expect(csv).toContain("\"Last certification reason\"");
  expect(csv).toContain("\"Certification count\"");
  expect(csv).toContain("\"Certification trail\"");
  expect(csv).toContain("\"4\"");
  expect(csv).toContain("Certified Q2 access");
  expect(csv).toContain("System Administrator");
  expect(csv).toContain("Annual owner review completed");
  expect(csv).toContain("\"Provisioned by\"");
  expect(csv).toContain("\"Amina Approver\"");
  expect(csv).toContain("\"Payroll (admin_privileged) conflicts with standard_user [Any Target / Global]: Separate payroll administration duties [prior-grant-9]\"");
  expect(csv).toContain("\"'=OPENURL\"");
  expect(csv).toContain("\"Employee offboarding completed\"");
  expect(csv).toContain("\"Auto-approved: approval step disabled by policy\"");
  expect(csv).toContain("\"Self-Approved (Policy Allowed)\"");
  expect(csv).toContain("\"Self-fulfilled by policy\"");
  for (let index = 1; index <= 61; index += 1) {
    expect(csv.split(`"Target ${index}"`).length - 1).toBe(1);
  }
  client.clear();
});

it("shows and prints self-fulfillment and certification history", async () => {
  const record = {
    id: "self-fulfilled-grant",
    employeeId: "employee-1",
    applicationName: "Finance ERP",
    accessType: "application",
    catalogSource: "application",
    catalogItemId: "finance-erp",
    privilegeLevel: "standard_user",
    accountUsername: null,
    businessJustification: "Policy audit test",
    grantDate: "2026-01-01",
    expiresAt: null,
    status: "active",
    grantType: "permanent",
    expiryState: "active",
    criticalSystem: false,
    systemOwner: null,
    systemOwnerEmployeeIds: [],
    reviewDue: false,
    nextReviewAt: null,
    lastCertifiedAt: null,
    ticketReference: null,
    sodOverrideReason: null,
    approvalPolicyFlag: null,
    selfFulfilledByPolicy: true,
    sodConflicts: [],
    requestedAt: "2026-01-01T10:00:00.000Z",
    requestedByUserId: "requester-id",
    requestedBy: "Amina Requester",
    approvedAt: "2026-01-01T11:00:00.000Z",
    approvedBy: "Amina Approver",
    approvalReason: "Approved",
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    provisionedAt: "2026-01-01T12:00:00.000Z",
    provisionedBy: "Amina Approver",
    provisioningEvidence: "Provisioned under policy",
    lastCertifiedBy: null,
    revocationReason: null,
    revokedAt: null,
    revokedBy: null,
    employee: {
      id: "employee-1", employeeId: "EMP-1", firstName: "Amina", lastName: "Khan",
      email: "amina@example.test", department: "Finance", status: "active",
    },
  };
  const event = {
    id: "fulfillment-event",
    eventType: "Provisioned",
    actorSnapshot: "Amina Approver",
    reason: "Self-fulfilled by policy: Provisioned under policy",
    payload: { selfFulfilledByPolicy: true, fulfillmentPolicyFlag: "self_fulfilled_by_policy" },
    occurredAt: "2026-01-01T12:00:00.000Z",
  };
  const certificationEvent = {
    id: "certification-event",
    eventType: "Certified",
    actorSnapshot: "Amina Business Owner",
    reason: "Quarterly certification retained",
    payload: { certifierRole: "Business Owner", nextReviewAt: "2026-04-01" },
    occurredAt: "2026-03-01T12:00:00.000Z",
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    return new Response(JSON.stringify(url.includes("/events")
      ? [certificationEvent, event]
      : {
        records: [record],
        total: 1,
        page: 1,
        pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 0 },
        approvalPolicy: { requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: 0, staleTime: Infinity, queryFn: async () => [] },
  } });
  let historyExport: Blob | undefined;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => {
    historyExport = blob;
    return "blob:history-export";
  }) });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  client.setQueryData(["/api/employees"], [{
    id: "employee-1", firstName: "Amina", lastName: "Khan", department: "Finance", status: "active",
  }]);
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);

  await userEvent.click(await screen.findByRole("button", { name: "View lifecycle audit history" }));
  const historyDialog = await screen.findByRole("dialog");
  expect(within(historyDialog).getByText("Self-fulfilled by policy")).toBeTruthy();
  expect(within(historyDialog).getByText("Certifications recorded: 1")).toBeTruthy();
  expect(within(historyDialog).getByText("Quarterly certification retained")).toBeTruthy();
  expect(within(historyDialog).getByText("Next review: 01-04-2026")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Print" }));
  expect(print).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Export history CSV" }));
  expect(historyExport).toBeTruthy();
  const historyCsv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(historyExport!);
  });
  expect(historyCsv).toContain("Self-fulfilled by policy");
  expect(historyCsv).toContain("\"1\"");
  expect(historyCsv).toContain("Quarterly certification retained");
  expect(historyCsv).toContain("01-04-2026");
  client.clear();
});

it("disables self-approval with a bilingual tooltip unless policy explicitly allows it", async () => {
  const user = userEvent.setup();
  localStorage.setItem("assetflow-language", "ar");
  const record = {
    id: "self-request",
    employeeId: "employee-1",
    applicationName: "Finance ERP",
    accessType: "application",
    catalogSource: "application",
    catalogItemId: "app-1",
    privilegeLevel: "standard_user",
    grantType: "permanent",
    grantDate: "2026-01-01",
    expiresAt: null,
    status: "pending_approval",
    expiryState: "active",
    requestedByUserId: "requester-id",
    requestedAt: "2026-01-02T10:00:00.000Z",
    approvalPolicyFlag: null,
    employee: { id: "employee-1", firstName: "Amina", lastName: "Admin", status: "active" },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records: [record],
        total: 1,
        page: 1,
        pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 1, pendingProvisioning: 0, reviewDue: 0 },
        approvalPolicy: { requireAccessApproval: true, allowSelfApproval: false },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><LanguageProvider><AccessGovernance /></LanguageProvider></QueryClientProvider>);
  expect(await screen.findByText("Finance ERP")).toBeTruthy();
  const approve = screen.getByRole("button", { name: "اعتماد" }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  const tooltipTrigger = screen.getByLabelText("يجب أن يعتمد مسؤول آخر الطلبات التي قدمتها.");
  await user.hover(tooltipTrigger);
  expect((await screen.findByRole("tooltip")).textContent).toBe("يجب أن يعتمد مسؤول آخر الطلبات التي قدمتها.");
  expect(screen.getByTestId("access-governance-page").getAttribute("dir")).toBe("rtl");
  client.clear();
});

it("updates the SoD rule preview when its scope changes", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records: [], total: 0, page: 1, pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 0 },
        approvalPolicy: { requireAccessApproval: true, allowSelfApproval: false },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "Add conflict rule" }));
  expect(screen.getByRole("status").textContent).toContain("on any registered CMDB target");

  await user.click(screen.getByRole("combobox", { name: "Rule scope" }));
  await user.click(await screen.findByRole("option", { name: "Same CMDB Target" }));
  expect(screen.getByRole("status").textContent).toContain("on the same registered CMDB target");
  expect(screen.getByRole("status").textContent).toContain("requires a documented override justification");
  client.clear();
});

it("allows the requester to approve their own row when the response policy permits it", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records: [{
          id: "self-request-allowed",
          employeeId: "employee-1",
          applicationName: "Finance ERP",
          accessType: "application",
          catalogSource: "application",
          catalogItemId: "app-1",
          privilegeLevel: "standard_user",
          grantType: "permanent",
          grantDate: "2026-01-01",
          expiresAt: null,
          status: "pending_approval",
          expiryState: "active",
          requestedByUserId: "requester-id",
          employee: { id: "employee-1", firstName: "Amina", lastName: "Admin", status: "active" },
        }],
        total: 1, page: 1, pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 1, pendingProvisioning: 0, reviewDue: 0 },
        approvalPolicy: { requireAccessApproval: true, allowSelfApproval: true },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  expect(await screen.findByText("Finance ERP")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(false);
  client.clear();
});

it("shows the dedicated review view with cadence and certification evidence", async () => {
  window.history.replaceState({}, "", "/access-governance?view=reviews");
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url.startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records: [{
          id: "review-grant",
          employeeId: "employee-1",
          applicationName: "Finance ERP",
          accessType: "application",
          catalogSource: "application",
          catalogItemId: "app-1",
          privilegeLevel: "standard_user",
          grantType: "permanent",
          grantDate: "2026-01-01",
          expiresAt: null,
          status: "active",
          expiryState: "active",
          nextReviewAt: "2026-06-01",
          lastCertifiedAt: "2026-03-01T12:00:00.000Z",
          lastCertifiedBy: "Taylor Reviewer",
          lastCertifiedRole: "System Administrator",
          lastCertificationReason: "Reviewed owner and access evidence.",
          reviewCadence: "semi_annual",
          reviewDue: true,
          systemOwner: "Jordan Owner · Casey Owner",
          systemOwnerEmployeeIds: ["employee-1"],
          employee: { id: "employee-1", firstName: "Amina", lastName: "Khan", employeeId: "E-1", status: "active" },
        }],
        total: 1, page: 1, pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 1 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  expect(await screen.findByText("Current access review")).toBeTruthy();
  expect(await screen.findByText("Jordan Owner · Casey Owner")).toBeTruthy();
  expect(screen.getByText("Semi-Annual")).toBeTruthy();
  expect(screen.getByText("System Administrator")).toBeTruthy();
  expect(screen.getByText("Reviewed owner and access evidence.")).toBeTruthy();
  await waitFor(() => expect(requested.some(url => url.includes("reviewView=true"))).toBe(true));
  client.clear();
});

it("toggles off a selected KPI and Reset filters clears every active filter", async () => {
  window.history.replaceState({}, "", "/access-governance?search=Finance&employeeId=employee-1&department=IT&status=all");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records: [], total: 0, page: 1, pageSize: 20,
        expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 2 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  const reviewCard = await screen.findByRole("button", { name: /Reviews Due/ });
  await user.click(reviewCard);
  await waitFor(() => expect(new URLSearchParams(window.location.search).get("status")).toBe("review_due"));
  await user.click(screen.getByRole("button", { name: /Reviews Due/ }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).has("status")).toBe(false));
  expect(new URLSearchParams(window.location.search).has("search")).toBe(false);
  expect(new URLSearchParams(window.location.search).has("employeeId")).toBe(false);
  expect(new URLSearchParams(window.location.search).has("department")).toBe(false);
  expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();
  client.clear();
});

it("exports translated access-audit headers in Arabic RTL", async () => {
  localStorage.setItem("assetflow-language", "ar");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/access-governance?")) {
      return new Response(JSON.stringify({
        records: [{
          id: "arabic-grant", employeeId: "employee-1", applicationName: "نظام الرواتب",
          accessType: "application", privilegeLevel: "standard_user", grantType: "permanent",
          businessJustification: "حاجة عمل", grantDate: "2026-01-01", expiresAt: null,
          status: "active", expiryState: "active", employee: {
            id: "employee-1", firstName: "أمينة", lastName: "مديرة", status: "active",
          },
        }],
        total: 1, page: 1, pageSize: 20,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  let exported: Blob | undefined;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => {
    exported = blob;
    return "blob:arabic-governance-export";
  }) });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><LanguageProvider><AccessGovernance /></LanguageProvider></QueryClientProvider>);
  const page = await screen.findByTestId("access-governance-page");
  expect(page.getAttribute("dir")).toBe("rtl");
  fireEvent.click(await screen.findByRole("button", { name: "تصدير CSV" }));
  await waitFor(() => expect(exported).toBeTruthy());
  const csv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(exported!);
  });
  expect(csv).toContain("\"تفاصيل تعارض فصل المهام\"");
  expect(csv).toContain("\"معتمد بواسطة\"");
  expect(csv).toContain("\"منفذ التجهيز التقني\"");
  expect(csv).toContain("\"سبب إلغاء الوصول\"");
  client.clear();
});

it("keeps elapsed active grants visible when navigating from an expired-access dashboard exception", async () => {
  window.history.replaceState({}, "", "/access-governance?status=expiry_review&search=Finance+ERP");
  const requests: string[] = [];
  const grant = {
    id: "elapsed-grant", employeeId: "employee-1", applicationName: "Finance ERP",
    accessType: "application", privilegeLevel: "read", accountUsername: "amina",
    businessJustification: "Finance duties", grantDate: "2020-01-01",
    expiresAt: "2020-02-01", status: "active", expiryState: "expired",
    employee: { id: "employee-1", firstName: "Amina", lastName: "Admin", employeeId: "EMP-1", status: "active" },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const params = new URL(url, "http://localhost").searchParams;
    // The existing API's expiry_review includes elapsed active grants; persisted-status
    // filtering with status=expired does not. Exercise the destination's actual queryFn.
    const records = params.get("status") === "expiry_review" && params.get("search") === grant.applicationName ? [grant] : [];
    return new Response(JSON.stringify({ records, total: records.length, page: 1, pageSize: 20 }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }));
  const client = new QueryClient({ defaultOptions: { queries: {
    retry: false, gcTime: 0, queryFn: async () => [],
  } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  expect(await screen.findByText("Finance ERP")).toBeTruthy();
  expect(screen.getByText("Amina Admin")).toBeTruthy();
  expect(requests.some(url => url.includes("status=expiry_review") && url.includes("search=Finance+ERP"))).toBe(true);
  client.clear();
});

it("selects multiple employees in the request modal and keeps IDs safe for SoD checks", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const employees = [
    {
      id: 101,
      employeeId: "EMP-101",
      firstName: "Amina",
      lastName: "Khan",
      email: null,
      department: null,
      status: "active",
    },
    {
      id: "employee-2",
      employeeId: null,
      firstName: "Omar",
      lastName: "Saleh",
      email: "omar@example.test",
      department: "Finance",
      status: "active",
    },
  ];
  const sodCheckRequests: Array<{ employeeIds: unknown[] }> = [];
  let submittedRequest: Record<string, unknown> | null = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/access-governance/sod-check")) {
      sodCheckRequests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ conflicts: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === "/api/access-governance/requests") {
      submittedRequest = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ records: [], approvalRequired: true }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      records: [],
      total: 0,
      page: 1,
      pageSize: 20,
      expirySummary: { expiring: 0, expired: 0, pendingApproval: 0, pendingProvisioning: 0, reviewDue: 0 },
      approvalPolicy: { requireAccessApproval: true, allowSelfApproval: false },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: 0, staleTime: Infinity, queryFn: async () => [] },
  } });
  client.setQueryData(["/api/employees"], employees);
  client.setQueryData(["/api/access-governance/catalog"], [{
    key: "application:app-1",
    id: "app-1",
    name: "Finance ERP",
    label: "Finance ERP",
    accessType: "application",
    source: "application",
    criticalSystem: false,
  }]);
  client.setQueryData(["/api/access-governance/sod-rules"], []);
  client.setQueryData(["/api/access-governance/revocation-checklist"], []);
  client.setQueryData(["/api/access-governance/approval-policy"], {
    requireAccessApproval: true,
    allowSelfApproval: false,
  });

  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "Request access" }));
  expect(await screen.findByRole("dialog", { name: "Request employee access" })).toBeTruthy();

  const aminaCheckbox = await screen.findByRole("checkbox", { name: /Amina Khan/ });
  await user.click(aminaCheckbox);
  await user.click(await screen.findByRole("checkbox", { name: /Omar Saleh/ }));

  const chipList = screen.getByRole("list", { name: "Selected employees" });
  expect(within(chipList).getByText("Amina Khan")).toBeTruthy();
  expect(within(chipList).getByText("Omar Saleh")).toBeTruthy();
  expect(screen.getByText("2/25")).toBeTruthy();
  await waitFor(() => {
    expect(sodCheckRequests.at(-1)?.employeeIds).toEqual(["101", "employee-2"]);
  });
  await user.click(screen.getByRole("combobox", { name: "Select a CMDB application or infrastructure server" }));
  await user.click(await screen.findByRole("option", { name: /Finance ERP/ }));
  await user.type(screen.getByLabelText("Business justification"), "Finance team access for monthly reporting.");
  const submitButton = screen.getByRole("button", { name: "Submit for approval" });
  await waitFor(() => expect((submitButton as HTMLButtonElement).disabled).toBe(false));
  await user.click(submitButton);
  await waitFor(() => expect(submittedRequest).toMatchObject({
    employeeIds: ["101", "employee-2"],
    catalogItemId: "app-1",
  }));
  client.clear();
});
