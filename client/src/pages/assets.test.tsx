import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Assets from "./assets";
import type { AssetWithAssignment } from "@shared/schema";

const authState = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "asset-viewer", permissions: authState.permissions } }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

const asset = {
  id: "asset-1",
  assetTag: "AST-0042",
  name: "Latitude 7420 Laptop",
  type: "laptop",
  status: "available",
  informationClassification: "internal",
  complianceStatus: "compliant",
  riskAssessmentScore: "low",
  licenseExpiryDate: null,
  warrantyExpiry: null,
  contractEndDate: null,
  linkedContracts: [],
} as unknown as AssetWithAssignment;

function renderAssets(currentAsset: AssetWithAssignment = asset) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
        queryFn: async ({ queryKey }) => queryKey[0] === "/api/assets" ? [currentAsset] : [],
      },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <Assets />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  authState.permissions = [];
});

describe("asset row action accessible names", () => {
  it.each([
    {
      permissions: [],
      visibleActions: ["Show QR code for Latitude 7420 Laptop"],
      hiddenActions: ["View Latitude 7420 Laptop", "Edit Latitude 7420 Laptop", "Delete Latitude 7420 Laptop"],
    },
    {
      permissions: ["asset_update"],
      visibleActions: ["Show QR code for Latitude 7420 Laptop", "View Latitude 7420 Laptop", "Edit Latitude 7420 Laptop"],
      hiddenActions: ["Delete Latitude 7420 Laptop"],
    },
    {
      permissions: ["asset_delete"],
      visibleActions: [
        "Show QR code for Latitude 7420 Laptop",
        "View Latitude 7420 Laptop",
        "Edit Latitude 7420 Laptop",
        "Delete Latitude 7420 Laptop",
      ],
      hiddenActions: [],
    },
  ])("names the actions visible to permissions $permissions", async ({ permissions, visibleActions, hiddenActions }) => {
    authState.permissions = permissions;
    renderAssets();

    expect(await screen.findByTestId("asset-row-asset-1")).toBeTruthy();
    for (const name of visibleActions) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    for (const name of hiddenActions) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("links a network-linked asset back to its device record", async () => {
    renderAssets({
      ...asset,
      linkedNetworkDevice: { id: "network-device-1", name: "Edge Router" },
    } as unknown as AssetWithAssignment);

    expect(await screen.findByTestId("asset-row-asset-1")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edge Router" }).getAttribute("href"))
      .toBe("/network-topology?deviceId=network-device-1");
  });
});
