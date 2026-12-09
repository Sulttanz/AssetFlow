import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PortalPage from "./portal";

const testState = vi.hoisted(() => ({
  apiRequest: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const [path, id, section] = queryKey;
    if (path === "/api/incidents") return {
      data: [{ id: "incident-1", incidentNumber: "INC-101", title: "VPN issue", status: "Resolved", assigneeName: "Ada Handler" }],
      isLoading: false, isError: false, refetch: vi.fn(),
    };
    if (path === "/api/service-requests" && id === undefined) return {
      data: [{ id: "request-1", requestNumber: "SR-101", title: "Software access", requesterId: "user-1", fulfillmentStage: "Completed", assigneeName: "Rami Resolver" }],
      isLoading: false, isError: false, refetch: vi.fn(),
    };
    if (path === "/api/service-requests" && id === "request-1" && section === "activity") return {
      data: [{ id: "activity-1", action: "Request closed", actorName: "Rami Resolver", createdAt: "2026-12-09T10:00:00.000Z" }],
      isLoading: false, isError: false, refetch: vi.fn(),
    };
    if (path === "/api/service-requests" && id === "request-1") return {
      data: { id: "request-1", requestNumber: "SR-101", title: "Software access", description: "Access request", fulfillmentStage: "Completed" },
      isLoading: false, isError: false, refetch: vi.fn(),
    };
    return { data: [], isLoading: false, isError: false, refetch: vi.fn() };
  },
  useMutation: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1", firstName: "Sam", employeeId: null, roles: [], permissions: [], assignedProjectIds: [] } }),
}));
vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ t: (value: string) => value }) }));
vi.mock("@/components/knowledge-base/article-detail-dialog", () => ({
  ArticleDetailDialog: () => null,
}));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: testState.apiRequest,
  getQueryFn: () => vi.fn(),
  queryClient: { invalidateQueries: vi.fn() },
}));

afterEach(() => {
  cleanup();
});

describe("self-service ticket attribution", () => {
  it("shows handlers in My Tickets and the actor beside request activity timestamps", async () => {
    render(<PortalPage />);

    expect(screen.getByText("Handled by")).toBeTruthy();
    expect(screen.getByText("Ada Handler")).toBeTruthy();
    expect(screen.getByText("Rami Resolver")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "SR-101" }));
    expect(await screen.findByText("Request closed")).toBeTruthy();
    expect(screen.getByText(/Rami Resolver ·/)).toBeTruthy();
  });
});
