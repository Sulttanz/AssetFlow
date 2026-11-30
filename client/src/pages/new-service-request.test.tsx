import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NewServiceRequestPage from "./new-service-request";

const authState = vi.hoisted(() => ({ user: {
  id: "agent-user", employeeId: null, username: "agent", roles: [{ name: "it_agent" }], permissions: ["ticket_manage"],
} as any }));
const requestState = vi.hoisted(() => ({ submitted: [] as Record<string, unknown>[] }));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: authState.user }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("wouter", () => ({
  Link: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => <a {...props}>{children}</a>,
  useLocation: () => ["/service-requests/new", vi.fn()],
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  requestState.submitted = [];
});

describe("service request requested-for selector", () => {
  it("shows one searchable employee picker and submits the employee reference", async () => {
    authState.user = {
      id: "agent-user", employeeId: null, username: "agent",
      roles: [{ name: "it_agent" }], permissions: ["ticket_manage"],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        requestState.submitted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: "request-created", requestNumber: "SR-1" }), { status: 201 });
      }
      const body = url.includes("/api/incidents/options")
        ? {
          projects: [],
          requesterEmployees: [{
            id: "employee-1", employeeId: "EMP-100", name: "Avery Morgan",
            email: "avery@example.test", department: "IT Operations", position: "Analyst", linkedUserId: null,
          }],
        }
        : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(<QueryClientProvider client={client}><NewServiceRequestPage /></QueryClientProvider>);

    const picker = await screen.findByTestId("service-request-requested-for-picker");
    expect(screen.queryByPlaceholderText("Search users…")).toBeNull();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /Avery Morgan/ }));
    fireEvent.change(screen.getByLabelText("Request title"), { target: { value: "Laptop setup" } });
    fireEvent.change(screen.getByPlaceholderText("Describe the service or item you need and any important requirements."), { target: { value: "Prepare a laptop for a new starter." } });
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));

    await waitFor(() => expect(requestState.submitted).toHaveLength(1));
    expect(requestState.submitted[0]).toMatchObject({ requestedForEmployeeId: "employee-1", title: "Laptop setup" });
    expect(requestState.submitted[0]).not.toHaveProperty("requesterId");
  });
});
