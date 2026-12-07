import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import EmployeeOffboardingDialog from "./employee-offboarding-dialog";
import { LanguageProvider } from "@/hooks/use-language";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "admin-1", permissions: ["offboarding_approve", "assignment_return"] },
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const review = {
  employeeId: "employee-1",
  status: "offboarding",
  canComplete: false,
  offboardingCase: { id: "case-1" },
  conditions: [{ value: "Fair", label: "Fair" }],
  checklist: [],
  hardwareAssets: [{
    assignmentId: "assignment-1",
    assetId: "asset-1",
    assetName: "Laptop",
    assetTag: "ASSET-1",
    assignedDate: "2026-12-01",
    includedAccessories: ["Charger", "Mouse"],
  }],
  softwareSeats: [],
  accessRights: [],
  linkedAccounts: [],
  blockers: { hardwareAssets: 1, softwareSeats: 0, accessRights: 0, activeAccounts: 0 },
};

beforeEach(() => {
  window.history.replaceState({}, "", "/employees");
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem("assetflow-language");
  document.documentElement.dir = "ltr";
});

it("shows issued accessories and submits selected returned items with the offboarding case", async () => {
  const requests: Array<{ url: string; body: any }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url, body });
    if (url.endsWith("/api/asset-handovers")) {
      return new Response(JSON.stringify({ id: "return-receipt-1" }), { status: 201, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(review), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const client = new QueryClient({ defaultOptions: {
    queries: {
      retry: false,
      gcTime: 0,
      queryFn: async ({ queryKey }) => {
        const response = await fetch(String(queryKey[0]));
        return response.json();
      },
    },
  } });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <LanguageProvider>
        <EmployeeOffboardingDialog
          employee={{ id: "employee-1", firstName: "Alex", lastName: "Morgan" } as any}
          open
          onOpenChange={vi.fn()}
          onManageAccess={vi.fn()}
          canForceArchive={false}
          onForceArchive={vi.fn()}
          onComplete={vi.fn()}
        />
      </LanguageProvider>
    </QueryClientProvider>,
  );

  const accessoryCheckbox = await screen.findByRole("checkbox", { name: "Accessory returned Mouse" });
  expect(screen.getByRole("checkbox", { name: "Accessory returned Charger" })).toBeTruthy();
  await user.click(accessoryCheckbox);
  await user.click(screen.getByRole("combobox", { name: "Condition on return Laptop" }));
  await user.click(await screen.findByRole("option", { name: "Fair" }));
  await user.click(screen.getByRole("button", { name: "Mark returned" }));

  await waitFor(() => {
    expect(requests.find(request => request.url.endsWith("/api/asset-handovers"))?.body).toMatchObject({
      type: "Return / Offboarding",
      employeeId: "employee-1",
      assetId: "asset-1",
      condition: "Fair",
      includedAccessories: ["Charger"],
      offboardingCaseId: "case-1",
    });
  });
  client.clear();
});
