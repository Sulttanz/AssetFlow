import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const state = vi.hoisted(() => ({
  cmdbEnabled: true,
  assetManagementEnabled: true,
  useQuery: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({ useQuery: state.useQuery }));
vi.mock("@/hooks/use-modules", () => ({
  useModules: () => ({
    isModuleEnabled: (module: string) => module === "cmdb" ? state.cmdbEnabled : state.assetManagementEnabled,
  }),
}));

import { ChangeImpactSelector } from "./change-impact-selector";

const options = {
  applications: [{
    id: "application-1", name: "Impact Payroll", category: "internal", criticalityRating: "P1",
    businessOwnerName: null, technicalOwnerName: null,
  }],
  servers: [{
    id: "server-1", hostname: "impact-server", ipAddress: null, environment: "production", status: "online",
  }],
  assets: [{
    id: "asset-1", name: "Impact Router", assetTag: "IMP-01", type: "network", category: null,
    criticalityRating: null, lifecycleStatus: "active",
  }],
};

afterEach(cleanup);

beforeEach(() => {
  state.cmdbEnabled = true;
  state.assetManagementEnabled = true;
  state.useQuery.mockReturnValue({ data: options, isLoading: false, isError: false });
});

describe("change impact selector module boundaries", () => {
  it("hides disabled asset options without losing their saved IDs during other selections", () => {
    state.assetManagementEnabled = false;
    const onChange = vi.fn();
    const props = {
      applicationIds: [],
      serverIds: ["server-1"],
      assetIds: ["asset-1"],
      onChange,
    };
    const { rerender } = render(<ChangeImpactSelector {...props} />);

    expect(screen.queryByText(/Registered assets/)).toBeNull();
    expect(screen.queryByLabelText(/Impact Router/)).toBeNull();
    fireEvent.click(screen.getByLabelText(/Impact Payroll/));
    expect(onChange).toHaveBeenCalledWith({
      applicationIds: ["application-1"],
      serverIds: ["server-1"],
      assetIds: ["asset-1"],
    });

    state.assetManagementEnabled = true;
    rerender(<ChangeImpactSelector {...props} />);
    expect((screen.getByLabelText(/Impact Router/) as HTMLInputElement).checked).toBe(true);
  });

  it("hides the target selector while CMDB is disabled", () => {
    state.cmdbEnabled = false;
    render(<ChangeImpactSelector
      applicationIds={["application-1"]}
      serverIds={["server-1"]}
      assetIds={["asset-1"]}
      onChange={vi.fn()}
    />);

    expect(screen.queryByText("Target Services & Assets")).toBeNull();
    expect(state.useQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });
});
