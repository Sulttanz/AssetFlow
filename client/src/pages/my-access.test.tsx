import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MyAccessPage from "./my-access";

const grants = [
  {
    id: "grant-application",
    targetName: "Finance Portal",
    targetType: "application",
    entitlement: "read_only",
    status: "active",
    grantDate: "2026-11-01",
    expiresAt: "2027-01-01",
    grantType: "time_bound",
    ticketReference: "REQ-1001",
  },
  {
    id: "grant-server",
    targetName: "ops-server-1",
    targetType: "server",
    entitlement: "remote_access",
    status: "expiring",
    grantDate: "2026-10-01",
    expiresAt: null,
    grantType: "permanent",
    ticketReference: null,
  },
  {
    id: "grant-system",
    targetName: "Legacy HR",
    targetType: "system",
    entitlement: "standard_user",
    status: "pending_approval",
    grantDate: "2026-12-01",
    expiresAt: null,
    grantType: "permanent",
    ticketReference: "REQ-1003",
  },
];

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: grants, isLoading: false, isError: false }),
}));
vi.mock("@/lib/queryClient", () => ({ getQueryFn: () => vi.fn() }));
vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ t: (text: string) => text }) }));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, description }: { title: string; description: string }) => (
    <header><h1>{title}</h1><p>{description}</p></header>
  ),
}));

afterEach(cleanup);

describe("My Access", () => {
  it("lists the user's application, server, and system grants as read-only details", () => {
    render(<MyAccessPage />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("Finance Portal")).toBeTruthy();
    expect(within(table).getByText("ops-server-1")).toBeTruthy();
    expect(within(table).getByText("Legacy HR")).toBeTruthy();
    expect(within(table).getByText("read_only")).toBeTruthy();
    expect(within(table).getByText("REQ-1001")).toBeTruthy();
    expect(within(table).getByText("Pending approval")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
