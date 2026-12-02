import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  queryOptions: [] as any[],
  requests: [] as string[],
  users: [
    { id: "active-user", firstName: "Amina", lastName: "Admin", username: "amina", email: "amina@example.test", employeeId: null, isActive: true, roles: [], createdAt: null },
    { id: "other-user", firstName: "Omar", lastName: "Operator", username: "omar", email: "omar@example.test", employeeId: null, isActive: true, roles: [], createdAt: null },
  ] as any[],
  activeSessions: { available: true, users: [{ id: "active-user" }] } as any,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: any) => {
    state.queryOptions.push(options);
    if (options.queryKey[0] === "/api/users") return { data: state.users, isLoading: false };
    if (options.queryKey[0] === "/api/users/employee-options") return { data: [], isLoading: false };
    if (options.queryKey[0] === "/api/dashboard/executive/active-users") return { data: state.activeSessions, isLoading: false, isError: false };
    return { data: undefined, isLoading: false, isError: false };
  },
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: async (_method: string, url: string) => {
    state.requests.push(url);
    return { json: async () => state.activeSessions };
  },
  queryClient: { invalidateQueries: vi.fn() },
}));

import UsersPage from "./users";

describe("Users active-session dashboard filter", () => {
  beforeEach(() => {
    state.queryOptions = [];
    state.requests = [];
    state.activeSessions = { available: true, users: [{ id: "active-user" }] };
    window.history.replaceState({}, "", "/users?activeNow=true");
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
  });

  it("shows only currently signed-in users and reads the session list without writing", async () => {
    render(<UsersPage />);
    expect(await screen.findByTestId("text-name-active-user")).toBeTruthy();
    expect(screen.queryByTestId("text-name-other-user")).toBeNull();
    expect(screen.getByText(/Showing current signed-in users/)).toBeTruthy();
    const query = state.queryOptions.find(option => option.queryKey[0] === "/api/dashboard/executive/active-users");
    expect(query.enabled).toBe(true);
    expect(query.staleTime).toBe(10_000);
    expect(query.refetchOnMount).toBe("always");
    expect(query.refetchOnWindowFocus).toBe(true);
    expect(query.refetchInterval).toBe(15_000);
    await query.queryFn();
    expect(state.requests).toEqual(["/api/dashboard/executive/active-users"]);
    expect(screen.getByRole("link", { name: "Clear filter" }).getAttribute("href")).toBe("/users");
    fireEvent.click(screen.getByRole("link", { name: "Clear filter" }));
    expect(await screen.findByTestId("text-name-other-user")).toBeTruthy();
  });

  it("does not show unrelated user rows when live session details are unavailable", () => {
    state.activeSessions = { available: false, users: [] };
    render(<UsersPage />);
    expect(screen.queryByTestId("text-name-active-user")).toBeNull();
    expect(screen.queryByTestId("text-name-other-user")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Current signed-in session details are temporarily unavailable.");
  });
});
