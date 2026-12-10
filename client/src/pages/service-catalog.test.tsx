import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServiceCatalog from "./service-catalog";

const testState = vi.hoisted(() => ({
  user: { id: "user-1", roles: [{ name: "end_user" }], permissions: [] as string[] },
  options: {
    canManage: false,
    canApprove: false,
    categories: [{ value: "Software", label: "Software" }],
    projects: [] as { id: string; name: string }[],
  },
  items: [{
    id: "catalog-service-1",
    title: "Install approved software",
    category: "Software",
    description: "Request a standard software installation.",
    icon: null,
    slaHours: 24,
    requiresApproval: true,
    approverRole: "Manager" as const,
    customFieldsSchema: [],
    status: "Active" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }],
  changeCatalog: {
    canManage: false,
    items: [{
      id: "change-catalog-1",
      code: "server-os-patch-reboot",
      title: "Server OS Patching & Reboot",
      category: "Infrastructure",
      changeType: "standard",
      risk: "medium",
      impactSummary: "A planned restart may briefly interrupt services.",
      description: "Apply approved operating-system patches to named servers.",
      defaultImplementationPlan: "Apply patches and verify health.",
      defaultRollbackPlan: "Restore the previous image.",
      defaultTestPlan: "Check service health.",
      isBuiltIn: true,
      isActive: true,
      displayOrder: 20,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }],
  },
  approvals: [] as any[],
  apiRequest: vi.fn(),
  invalidateQueries: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    if (queryKey[0] === "/api/service-catalog/options") return {
      data: testState.options, isLoading: false, isError: false, refetch: vi.fn(),
    };
    if (queryKey[0] === "/api/service-catalog/items") return {
      data: testState.items, isLoading: false, isError: false, refetch: vi.fn(),
    };
    if (queryKey[0] === "/api/change-catalog/items") return {
      data: testState.changeCatalog, isLoading: false, isError: false, refetch: vi.fn(),
    };
    return { data: testState.approvals, isLoading: false, isError: false, refetch: vi.fn() };
  },
  useMutation: (config: any) => ({
    mutate: (value: any) => {
      void Promise.resolve()
        .then(() => config.mutationFn(value))
        .then((result: any) => config.onSuccess?.(result))
        .catch((error: Error) => config.onError?.(error));
    },
    isPending: false,
  }),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: testState.user }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: testState.toast }) }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: testState.apiRequest,
  queryClient: { invalidateQueries: testState.invalidateQueries },
}));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

beforeEach(() => {
  testState.user = { id: "user-1", roles: [{ name: "end_user" }], permissions: [] };
  testState.options = {
    canManage: false,
    canApprove: false,
    categories: [{ value: "Software", label: "Software" }],
    projects: [],
  };
  testState.approvals = [];
  testState.apiRequest.mockReset();
  testState.apiRequest.mockResolvedValue({
    ok: true,
    json: async () => ({
      request: { id: "request-1", requestNumber: "SR-12345", title: "Install approved software", approvalStatus: "pending" },
      approval: { id: "approval-1", status: "Pending" },
    }),
    text: async () => "",
  });
});

describe("service catalog", () => {
  it("lets standard users browse and request without exposing management controls", () => {
    render(<ServiceCatalog />);
    const list = screen.getByTestId("service-catalog-list");
    expect(within(list).getByTestId("service-catalog-row-catalog-service-1").textContent).toContain("Install approved software");
    expect(list.textContent).toContain("24h target");
    expect(list.textContent).toContain("Manager approval");
    expect(screen.getByRole("button", { name: "Request" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Catalog management" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create service" })).toBeNull();
  });

  it("lets users browse built-in change templates and opens the existing change request form", async () => {
    const user = userEvent.setup();
    render(<ServiceCatalog />);
    await user.click(screen.getByRole("tab", { name: "Changes Catalog" }));

    const card = await screen.findByTestId("change-catalog-item-server-os-patch-reboot");
    expect(card.textContent).toContain("Standard");
    expect(card.textContent).toContain("medium risk");
    expect(card.textContent).toContain("A planned restart may briefly interrupt services.");
    const requestLink = within(card).getByRole("link", { name: /Request this change/ });
    expect(requestLink.getAttribute("href")).toBe("/changes/new?catalogItem=change-catalog-1");
    expect(within(card).queryByRole("button", { name: "Edit item" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add change item" })).toBeNull();
  });

  it("shows Browse services beside the approval queue without catalog management controls", async () => {
    const user = userEvent.setup();
    testState.user = { id: "manager-1", roles: [{ name: "it_manager" }], permissions: [] };
    testState.options = { ...testState.options, canManage: true, canApprove: true };
    testState.approvals = [{
      id: "approval-1",
      ticketId: "request-1",
      requestNumber: "SR-PENDING-1",
      title: "Install approved software",
      requesterName: "A. Requester",
      catalogTitle: "Software installation",
      approverRole: "Manager",
      status: "Pending",
      createdAt: "2026-12-09T00:00:00.000Z",
      customFieldValues: {},
    }];

    window.history.replaceState({}, "", "/service-catalog?tab=approvals");
    render(<ServiceCatalog />);
    expect(await screen.findByRole("heading", { name: "Approval Queue" })).toBeTruthy();
    expect(screen.getByText("SR-PENDING-1")).toBeTruthy();
    expect(screen.getByText(/requested by A. Requester/)).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Catalog management" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Browse services" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Approval Queue" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Changes Catalog" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create service" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit service" })).toBeNull();
    expect(screen.queryByTestId("service-catalog-management-list")).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Browse services" }));
    expect(await screen.findByTestId("service-catalog-list")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Catalog management" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create service" })).toBeNull();
  });

  it("keeps catalog management available from the service catalog route", () => {
    testState.user = { id: "manager-1", roles: [{ name: "it_manager" }], permissions: [] };
    testState.options = { ...testState.options, canManage: true, canApprove: true };
    window.history.replaceState({}, "", "/service-catalog");
    render(<ServiceCatalog />);
    expect(screen.getByRole("tab", { name: "Catalog management" })).toBeTruthy();
  });

  it("shows change catalog editing controls only to authorized managers", async () => {
    const user = userEvent.setup();
    testState.user = { id: "manager-1", roles: [{ name: "it_manager" }], permissions: [] };
    testState.options = { ...testState.options, canManage: true };
    render(<ServiceCatalog />);
    await user.click(screen.getByRole("tab", { name: "Changes Catalog" }));
    expect(await screen.findByRole("button", { name: "Add change item" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit item" })).toBeTruthy();
  });

  it("returns users without approval rights to the service catalog instead of an empty view", async () => {
    window.history.replaceState({}, "", "/service-catalog?tab=approvals");
    render(<ServiceCatalog />);
    expect(await screen.findByTestId("service-catalog-list")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Approval Queue" })).toBeNull();
  });

  it("confirms a submission accessibly and keeps the requester on Browse services", async () => {
    window.history.replaceState({}, "", "/service-catalog");
    render(<ServiceCatalog />);
    fireEvent.click(screen.getByRole("button", { name: "Request" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));

    const confirmation = await screen.findByRole("status");
    expect(confirmation.textContent).toContain("Request received");
    expect(confirmation.textContent).toContain("SR-12345");
    expect(window.location.pathname).toBe("/service-catalog");

    fireEvent.click(within(confirmation).getByRole("button", { name: "Return to services" }));
    await waitFor(() => expect(screen.getByTestId("service-catalog-list")).toBeTruthy());
    expect(window.location.pathname).toBe("/service-catalog");
  });

  it("keeps an approver on Browse services after submitting from the approval workspace", async () => {
    const user = userEvent.setup();
    testState.options = { ...testState.options, canApprove: true };
    window.history.replaceState({}, "", "/service-catalog?tab=approvals");
    render(<ServiceCatalog />);

    await user.click(await screen.findByRole("tab", { name: "Browse services" }));
    await user.click(await screen.findByRole("button", { name: "Request" }));
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    expect((await screen.findByRole("status")).textContent).toContain("Request received");
    expect(window.location.pathname).toBe("/service-catalog");
    expect(window.location.search).toBe("?tab=approvals");

    await user.click(screen.getByRole("button", { name: "Return to services" }));
    expect(await screen.findByTestId("service-catalog-list")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Browse services" }).getAttribute("data-state")).toBe("active");
    expect(screen.queryByRole("tab", { name: "Catalog management" })).toBeNull();
  });
});
