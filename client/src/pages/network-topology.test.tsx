import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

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
    {
      id: "server-1", name: "App Server", deviceType: "server", hostname: "app-01",
      managementIp: "10.0.0.4", manufacturer: "NetCo", model: "S-1",
      serialNumber: null, firmwareVersion: null, zoneId: "zone-edge",
      zoneName: "Edge network", status: "active", notes: null,
    },
  ],
  links: [
    {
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
    },
    {
      id: "link-2",
      sourceDeviceId: "router-1",
      targetDeviceId: "server-1",
      linkType: "connection",
      sourceInterface: "ge-0/0/2",
      targetInterface: "eth0",
      notes: null,
      sourceName: "Edge Router",
      sourceHostname: "edge-01",
      targetName: "App Server",
      targetHostname: "app-01",
    },
  ],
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (originalRevokeObjectURL) Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe("network topology inventory", () => {
  it("labels missing documented links separately from device operating status", () => {
    render(<NetworkTopologyPage />);

    const accessPointRow = screen.getByRole("row", { name: /Lobby Access Point/ });
    const routerRow = screen.getByRole("row", { name: /Edge Router/ });
    expect(within(accessPointRow).getByText("No links documented")).toBeTruthy();
    expect(within(routerRow).getByText("Links documented")).toBeTruthy();
    expect(screen.getByText(/not traffic/)).toBeTruthy();
    expect(screen.getByText(/zero recorded links does not prove physical disconnection/)).toBeTruthy();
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

  it("shows registered connection counts and sorts the device inventory both ways", async () => {
    const user = userEvent.setup();
    render(<NetworkTopologyPage />);

    const routerRow = screen.getByRole("row", { name: /Edge Router/ });
    const serverRow = screen.getByRole("row", { name: /App Server/ });
    const noLinksRow = screen.getByRole("row", { name: /Lobby Access Point/ });
    expect(within(routerRow).getByRole("group", { name: "2 registered connections" })).toBeTruthy();
    expect(within(serverRow).getByRole("group", { name: "1 registered connection" })).toBeTruthy();
    expect(within(noLinksRow).getByRole("group", { name: "0 registered connections" })).toBeTruthy();

    const deviceOrder = () => Array.from(document.querySelectorAll("tbody tr"))
      .map(row => row.querySelector(".font-medium")?.textContent);
    const sortButton = screen.getByRole("button", { name: "Sort by registered connection count, not sorted" });
    const sortHeader = sortButton.closest("th");
    expect(sortHeader?.getAttribute("aria-sort")).toBe("none");

    await user.click(sortButton);
    expect(deviceOrder()).toEqual(["Lobby Access Point", "App Server", "Core Switch", "Edge Router"]);
    expect(sortHeader?.getAttribute("aria-sort")).toBe("ascending");

    await user.click(screen.getByRole("button", { name: "Sort by registered connection count, ascending" }));
    expect(deviceOrder()).toEqual(["Edge Router", "App Server", "Core Switch", "Lobby Access Point"]);
    expect(sortHeader?.getAttribute("aria-sort")).toBe("descending");
  });

  it("exports only search-matching devices with zone and careful connectivity details", async () => {
    const user = userEvent.setup();
    let exportedBlob: Blob | undefined;
    const createObjectURL = vi.fn((blob: Blob) => {
      exportedBlob = blob;
      return "blob:network-devices";
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<NetworkTopologyPage />);
    await user.type(screen.getByRole("textbox", { name: "Search network records" }), "lobby");
    await user.click(screen.getByRole("button", { name: "Export devices with no links documented as CSV" }));

    expect(exportedBlob).toBeInstanceOf(Blob);
    const csv = await readBlob(exportedBlob!);
    expect(csv).toContain('"Device name","Device type","Hostname","Management IP"');
    expect(csv).toContain('"Zone name","Zone code"');
    expect(csv).toContain('"Lobby Access Point"');
    expect(csv).toContain('"Edge network","EDGE"');
    expect(csv).toContain('"No links documented"');
    expect(csv).toContain('"No topology link is recorded; real-world connectivity is unknown."');
    expect(csv).not.toContain("Edge Router");
    expect(anchorClick).toHaveBeenCalledOnce();
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledOnce();
  });
});
