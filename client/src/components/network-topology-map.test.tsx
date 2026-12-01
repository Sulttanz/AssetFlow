import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import NetworkTopologyMap from "./network-topology-map";

const zones = [{
  id: "zone-edge",
  name: "Edge network",
  code: "EDGE",
  cidr: "10.10.0.0/24",
  securityLevel: "dmz",
  description: null,
  isActive: true,
}];

const devices = [
  {
    id: "router-1", name: "Edge Router", deviceType: "router", hostname: "edge-01",
    managementIp: "10.10.0.1", manufacturer: "NetCo", model: "R-1",
    serialNumber: "SER-1", firmwareVersion: "4.2", zoneId: "zone-edge",
    zoneName: "Edge network", status: "active", notes: "Primary edge router",
  },
  {
    id: "switch-1", name: "Core Switch", deviceType: "switch", hostname: "core-01",
    managementIp: "10.10.0.2", manufacturer: "NetCo", model: "S-1",
    serialNumber: null, firmwareVersion: null, zoneId: null,
    zoneName: null, status: "maintenance", notes: null,
  },
  {
    id: "ap-1", name: "Lobby Access Point", deviceType: "access_point", hostname: "lobby-ap",
    managementIp: "10.10.0.3", manufacturer: "NetCo", model: "AP-1",
    serialNumber: null, firmwareVersion: null, zoneId: "zone-edge",
    zoneName: "Edge network", status: "active", notes: null,
  },
];

const links = [{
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
}];

function renderMap(search = "") {
  return render(
    <NetworkTopologyMap
      zones={zones}
      devices={devices}
      links={links}
      search={search}
      onSearchChange={vi.fn()}
      selectedDeviceId={null}
      onSelectDevice={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe("network topology map", () => {
  it("groups devices by zone and shows recorded links only", () => {
    const { container } = renderMap();
    const map = container.querySelector("svg[role='group']")!;

    expect(screen.getByText("Edge network")).toBeTruthy();
    expect(screen.getByText("Unassigned")).toBeTruthy();
    expect(screen.getByLabelText("Edge Router to Core Switch, Uplink")).toBeTruthy();
    expect(map.getAttribute("aria-label")).toContain("3 matching registered devices and 1 recorded connection");
    expect(screen.getByText("No links documented: 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Lobby Access Point.*no links documented/ })).toBeTruthy();
    expect(screen.getByText(/Missing or unrecorded connections are not shown/)).toBeTruthy();
  });

  it("filters devices with search and reports when no devices match", () => {
    const onSearchChange = vi.fn();
    const { rerender } = render(
      <NetworkTopologyMap
        zones={zones}
        devices={devices}
        links={links}
        search="core"
        onSearchChange={onSearchChange}
        selectedDeviceId={null}
        onSelectDevice={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: /Core Switch/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Edge Router/ })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Search topology devices" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Search topology devices" }), { target: { value: "router" } });
    expect(onSearchChange).toHaveBeenCalledWith("router");

    rerender(
      <NetworkTopologyMap
        zones={zones}
        devices={devices}
        links={links}
        search="not-a-device"
        onSearchChange={onSearchChange}
        selectedDeviceId={null}
        onSelectDevice={vi.fn()}
      />,
    );
    expect(screen.getByText("No matching devices")).toBeTruthy();
    expect(screen.getByText("No links documented: 0")).toBeTruthy();
  });

  it("counts only matching devices without links while checking links against the full register", () => {
    const { rerender } = renderMap("lobby");
    expect(screen.getByText("No links documented: 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Lobby Access Point.*no links documented/ })).toBeTruthy();

    rerender(
      <NetworkTopologyMap
        zones={zones}
        devices={devices}
        links={links}
        search="core"
        onSearchChange={vi.fn()}
        selectedDeviceId={null}
        onSelectDevice={vi.fn()}
      />,
    );
    expect(screen.getByText("No links documented: 0")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Core Switch/ })).toBeTruthy();
  });

  it("explains that no documented links does not prove no real connection exists", () => {
    render(
      <NetworkTopologyMap
        zones={zones}
        devices={devices}
        links={links}
        search=""
        onSearchChange={vi.fn()}
        selectedDeviceId="ap-1"
        onSelectDevice={vi.fn()}
      />,
    );

    expect(screen.getByText("No links documented", { selector: "dd" })).toBeTruthy();
    expect(screen.getByText(/This does not confirm whether a real connection exists/)).toBeTruthy();
  });

  it("identifies devices above the registered-link baseline without implying traffic bottlenecks", () => {
    const extraDevices = [
      { ...devices[2], id: "leaf-1", name: "Leaf One", hostname: "leaf-01" },
      { ...devices[2], id: "leaf-2", name: "Leaf Two", hostname: "leaf-02" },
    ];
    const devicesWithLeaves = [...devices, ...extraDevices];
    const registeredLinks = ["switch-1", "ap-1", "leaf-1", "leaf-2"].flatMap((targetDeviceId, index) =>
      [0, 1].map(copy => ({
        ...links[0],
        id: `registered-${index}-${copy}`,
        sourceDeviceId: "router-1",
        targetDeviceId,
        targetName: devicesWithLeaves.find(device => device.id === targetDeviceId)!.name,
        targetHostname: devicesWithLeaves.find(device => device.id === targetDeviceId)!.hostname,
        sourceName: "Edge Router",
        sourceHostname: "edge-01",
        sourceInterface: `ge-0/0/${index}-${copy}`,
      })),
    );

    render(
      <NetworkTopologyMap
        zones={zones}
        devices={devicesWithLeaves}
        links={registeredLinks}
        search=""
        onSearchChange={vi.fn()}
        selectedDeviceId={null}
        onSelectDevice={vi.fn()}
      />,
    );

    const router = screen.getByRole("button", { name: /Edge Router.*8 documented connections.*above the relative registered-connection threshold/ });
    expect(router.getAttribute("aria-describedby")).toBe("topology-connectivity-note");
    expect(screen.getByText("HIGH LINKS · 8")).toBeTruthy();
    expect(screen.getByText("Higher documented connections: 1")).toBeTruthy();
    expect(screen.getByText(/not traffic analysis and does not establish a bottleneck/)).toBeTruthy();
  });

  it("supports selecting devices by keyboard and exposes recorded details", () => {
    const onSelectDevice = vi.fn();
    const { rerender } = render(
      <NetworkTopologyMap
        zones={zones}
        devices={devices}
        links={links}
        search=""
        onSearchChange={vi.fn()}
        selectedDeviceId={null}
        onSelectDevice={onSelectDevice}
      />,
    );

    const router = screen.getByRole("button", { name: /Edge Router/ });
    fireEvent.keyDown(router, { key: "Enter" });
    expect(onSelectDevice).toHaveBeenCalledWith("router-1");

    rerender(
      <NetworkTopologyMap
        zones={zones}
        devices={devices}
        links={links}
        search=""
        onSearchChange={vi.fn()}
        selectedDeviceId="router-1"
        onSelectDevice={onSelectDevice}
      />,
    );
    expect(screen.getByRole("heading", { name: "Device record" })).toBeTruthy();
    expect(screen.getByText("Primary edge router")).toBeTruthy();
    expect(screen.getByText("1", { selector: "dd" })).toBeTruthy();
  });

  it("supports zoom controls and resets to the default scale", () => {
    renderMap();

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("115%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
    expect(screen.getByText("100%")).toBeTruthy();
  });
});
