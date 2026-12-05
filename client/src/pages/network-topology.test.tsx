import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  zones: [{
    id: "zone-edge",
    name: "Edge network",
    code: "EDGE",
    cidr: null,
    securityLevel: "internal",
    description: null,
    isActive: true,
  }],
  devices: [
    {
      id: "router-1", name: "Edge Router", deviceType: "router", hostname: "edge-01",
      managementIp: "10.0.0.1", manufacturer: "NetCo", model: "R-1",
      serialNumber: null, firmwareVersion: "4.2", zoneId: "zone-edge",
      zoneName: "Edge network", status: "active", notes: null,
    },
    {
      id: "switch-1", name: "Core Switch", deviceType: "switch", hostname: "core-01",
      managementIp: "10.0.0.2", manufacturer: "NetCo", model: "S-1",
      serialNumber: null, firmwareVersion: null, zoneId: "zone-edge",
      zoneName: "Edge network", status: "maintenance", notes: null,
    },
    {
      id: "ap-1", name: "Lobby Access Point", deviceType: "access_point", hostname: "lobby-ap",
      managementIp: "10.0.0.3", manufacturer: "NetCo", model: "AP-1",
      serialNumber: null, firmwareVersion: null, zoneId: "zone-edge",
      zoneName: "Edge network", status: "active", notes: null,
    },
  ],
  links: [{
    id: "link-1",
    sourceDeviceId: "router-1",
    targetDeviceId: "switch-1",
    linkType: "uplink",
    sourceInterface: "ge-0/0/1",
    targetInterface: "port-1",
    notes: null,
    sourceName: "Edge Router",
    sourceHostname: "edge-01",
    targetName: "Core Switch",
    targetHostname: "core-01",
  }],
  rules: [],
  options: { zones: [], devices: [], owners: [] },
}));

vi.mock("@tanstack/react-query", async importOriginal => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
      data: queryKey[0] === "/api/network-topology/zones" ? fixtures.zones
        : queryKey[0] === "/api/network-topology/devices" ? fixtures.devices
          : queryKey[0] === "/api/network-topology/links" ? fixtures.links
            : queryKey[0] === "/api/network-topology/firewall-rules" ? fixtures.rules
              : fixtures.options,
      isLoading: false,
      isError: false,
    }),
    useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  };
});
vi.mock("@/components/layout/header", () => ({ default: () => null }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { permissions: ["asset_update"], roles: [] } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import NetworkTopologyPage from "./network-topology";

beforeEach(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(cleanup);

describe("network topology inventory", () => {
  it("labels missing documented links separately from device operating status", () => {
    render(<NetworkTopologyPage />);

    const accessPointRow = screen.getByRole("row", { name: /Lobby Access Point/ });
    const routerRow = screen.getByRole("row", { name: /Edge Router/ });
    expect(within(accessPointRow).getByText("No links documented")).toBeTruthy();
    expect(within(routerRow).getByText("Links documented")).toBeTruthy();
    expect(screen.getByText(/a missing link does not prove physical disconnection/)).toBeTruthy();
    expect(screen.getByText("No links documented: 1")).toBeTruthy();
  });

  it("filters devices without documented links and updates the count with search", async () => {
    const user = userEvent.setup();
    render(<NetworkTopologyPage />);

    await user.click(screen.getByRole("combobox", { name: "Device connection filter" }));
    await user.click(screen.getByRole("option", { name: "No links documented" }));

    expect(screen.getByRole("row", { name: /Lobby Access Point/ })).toBeTruthy();
    expect(screen.queryByRole("row", { name: /Edge Router/ })).toBeNull();
    expect(screen.getByText("No links documented: 1")).toBeTruthy();

    const search = screen.getByRole("textbox", { name: "Search network records" });
    await user.type(search, "core");
    expect(screen.getByText("No links documented: 0")).toBeTruthy();
    expect(screen.getByText("No devices match this search and link filter.")).toBeTruthy();

    await user.clear(search);
    await user.type(search, "lobby");
    expect(screen.getByText("No links documented: 1")).toBeTruthy();
    expect(screen.getByRole("row", { name: /Lobby Access Point/ })).toBeTruthy();
  });
});
