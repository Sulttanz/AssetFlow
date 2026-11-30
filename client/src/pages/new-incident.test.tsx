import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NewIncidentPage from "./new-incident";

const authState = vi.hoisted(() => ({ user: {
  id: "external-user", employeeId: null, username: "external", roles: [{ name: "end_user" }], permissions: [],
} as any }));
const intakeState = vi.hoisted(() => ({ submitted: [] as Record<string, unknown>[] }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: authState.user }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderIntake(
  projects: { id: string; name: string }[],
  linkedEmployee = false,
  staff = false,
  requesterEmployees: Record<string, unknown>[] = [],
) {
  intakeState.submitted = [];
  authState.user = staff
    ? { id: "agent-user", employeeId: null, username: "agent", roles: [{ name: "it_agent" }], permissions: ["ticket_manage"] }
    : { id: "external-user", employeeId: linkedEmployee ? "employee-1" : null, username: "external", roles: [{ name: "end_user" }], permissions: [] };
  vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      intakeState.submitted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: "incident-created", incidentNumber: "INC-1" }), { status: 201 });
    }
    return new Response(JSON.stringify({
      projects, selectedProjectId: projects.length === 1 ? projects[0].id : null,
      catalog: [{ id: "global", name: "VPN connection", description: "Report a VPN issue", category: "Network", projectId: null }],
      incidentCatalog: [{ id: "global", name: "VPN connection", description: "Report a VPN issue", category: "Network", projectId: null, defaultPriority: "P2", defaultImpact: "high", defaultUrgency: "medium", defaultAssignmentGroup: "Network Operations" }],
      assignedAssets: [], linkedEmployee,
      users: [{ id: "agent-1", name: "Agent One" }],
      managedAssignmentGroups: [{ id: 1, name: "Network Operations" }],
      slaPolicies: [{ id: "sla-1", name: "P2 Standard", priority: "P2" }],
      requesterEmployees,
    }), { status: 200, headers: { "content-type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}><NewIncidentPage /></QueryClientProvider>);
}

describe("simplified project incident intake", () => {
  it("locks the only assigned project and hides technical and employee-only controls", async () => {
    renderIntake([{ id: "project-1", name: "Customer Portal" }]);
    await screen.findByText("Customer Portal");
    await waitFor(() => {
      expect(screen.queryByLabelText(/^Project/)).toBeNull();
      expect(screen.getByText(/automatically selected/)).toBeTruthy();
    });
    expect(screen.getByLabelText("Subject")).toBeTruthy();
    expect(screen.getByLabelText(/Incident type/)).toBeTruthy();
    for (const field of ["Priority", "Urgency", "Impact", "Assignment group (optional)", "Assigned engineer (optional)", "SLA policy (optional)", "Affected device (optional)"]) {
      expect(screen.queryByLabelText(field)).toBeNull();
    }
    expect(screen.getByLabelText(/Attachments/).getAttribute("multiple")).not.toBeNull();
  });

  it("allows an internal employee without projects and hides the project picker", async () => {
    renderIntake([], true);
    expect(await screen.findByText(/Internal company incident/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Project/)).toBeNull();
    await waitFor(() => expect((screen.getByRole("button", { name: /Submit incident/i }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("lets a linked employee with an assigned project choose company-wide or project scope", async () => {
    renderIntake([{ id: "project-1", name: "Operations Upgrade" }], true);
    const scope = await screen.findByLabelText("Incident scope") as HTMLSelectElement;
    expect(scope.value).toBe("project");
    expect(await screen.findByText(/automatically selected/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Project/)).toBeNull();
    await waitFor(() => expect((screen.getByRole("button", { name: /Submit incident/i }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("shows a project picker only when multiple projects are assigned", async () => {
    renderIntake([{ id: "one", name: "First" }, { id: "two", name: "Second" }]);
    const picker = await screen.findByLabelText("Project") as HTMLSelectElement;
    expect(Array.from(picker.options).map(option => option.value)).toEqual(["", "one", "two"]);
  });

  it("keeps technical routing fields out of the staff intake form too", async () => {
    renderIntake([], false, true);
    await screen.findByLabelText(/Incident type/);
    for (const field of ["Priority", "Urgency", "Impact", "Assignment group", "Assigned engineer", "SLA policy"]) {
      expect(screen.queryByLabelText(new RegExp(field, "i"))).toBeNull();
    }
  });

  it("allows an unlinked user with no projects to submit a global incident", async () => {
    renderIntake([]);
    expect(await screen.findByText(/Internal company incident/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    const submit = screen.getByRole("button", { name: /Submit incident/i }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
  });

  it("uses one searchable employee picker and submits the selected employee reference", async () => {
    renderIntake([], false, true, [{
      id: "employee-1", name: "Avery Morgan", employeeId: "EMP-100", email: "avery@example.test",
      department: "IT Operations", position: "Analyst", linkedUserId: null,
    }]);
    const picker = await screen.findByTestId("incident-requested-for-picker");
    expect(screen.queryByPlaceholderText("Search users…")).toBeNull();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /Avery Morgan/ }));
    fireEvent.change(screen.getByLabelText(/Incident type/), { target: { value: "global" } });
    fireEvent.change(screen.getByLabelText("Incident title"), { target: { value: "Printer unavailable" } });
    fireEvent.change(screen.getByPlaceholderText("Describe the symptoms and their effect on your work."), { target: { value: "The shared printer is offline." } });
    fireEvent.click(screen.getByRole("button", { name: /Submit incident/i }));
    await waitFor(() => expect(intakeState.submitted).toHaveLength(1));
    expect(intakeState.submitted[0]).toMatchObject({ requestedForEmployeeId: "employee-1" });
    expect(intakeState.submitted[0]).not.toHaveProperty("requesterId");
  });
});
