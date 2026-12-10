import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChangeCatalogPage from "./change-catalog";

const state = vi.hoisted(() => ({
  user: { id: "user-1", roles: [{ name: "end_user" }], permissions: [] as string[] },
  catalog: {
    canManage: false,
    items: [{
      id: "change-template-1",
      code: "server-os-patch-reboot",
      title: "Server OS Patching & Reboot",
      category: "Infrastructure",
      changeType: "standard",
      risk: "medium",
      impactSummary: "A planned restart may briefly interrupt services.",
      description: "Apply approved operating-system patches.",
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
  invalidateQueries: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: state.catalog, isLoading: false, isError: false, refetch: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: vi.fn(),
  queryClient: { invalidateQueries: state.invalidateQueries },
}));

describe("standalone Changes Catalog page", () => {
  beforeEach(() => {
    state.user = { id: "user-1", roles: [{ name: "end_user" }], permissions: [] };
  });
  afterEach(() => cleanup());

  it("shows built-in templates and opens the existing prefilled change request flow", () => {
    render(<ChangeCatalogPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Changes Catalog" })).toBeTruthy();
    const card = screen.getByTestId("change-catalog-item-server-os-patch-reboot");
    expect(card.textContent).toContain("Standard");
    expect(card.textContent).toContain("medium risk");
    expect(card.textContent).toContain("A planned restart may briefly interrupt services.");
    expect(within(card).getByRole("link", { name: /Request this change/ }).getAttribute("href"))
      .toBe("/changes/new?catalogItem=change-template-1");
    expect(screen.queryByRole("button", { name: "Add change item" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Edit item" })).toBeNull();
  });

  it("shows management controls to change catalog managers", () => {
    state.user = { id: "manager-1", roles: [{ name: "it_manager" }], permissions: [] };
    render(<ChangeCatalogPage />);
    expect(screen.getByRole("button", { name: "Add change item" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit item" })).toBeTruthy();
  });

  it("honors the change_manage permission for catalog management", () => {
    state.user = { id: "manager-2", roles: [{ name: "end_user" }], permissions: ["change_manage"] };
    render(<ChangeCatalogPage />);
    expect(screen.getByRole("button", { name: "Add change item" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit item" })).toBeTruthy();
  });
});
