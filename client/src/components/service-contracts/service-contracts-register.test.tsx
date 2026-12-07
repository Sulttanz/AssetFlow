import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContract } from "@shared/schema";
import { LanguageProvider } from "@/hooks/use-language";
import ServiceContractsRegister from "./service-contracts-register";
import { SupportSlaWarranty } from "./support-sla-warranty";
import { buildServiceContractCsv } from "./service-contract-utils";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "asset-manager", permissions: ["asset_view", "asset_update"], roles: [{ name: "it_manager" }] } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const serviceContracts: ServiceContract[] = [
  {
    id: 1,
    contractNumber: "SC-2026-014",
    contractName: "Atlas platform support",
    projectId: "project-1",
    clientId: null,
    slaPolicyId: "sla-1",
    contractType: null,
    vendorName: null,
    seatQuantity: null,
    annualValue: null,
    applicationId: null,
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    renewalNoticeDays: 60,
    status: "near_expiration",
    notes: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  },
];

const projects = [{ id: "project-1", title: "Atlas Upgrade" }];
const policies = [{
  id: "sla-1",
  name: "Gold Support",
  priority: "P1",
  responseHours: 1,
  resolutionHours: 4,
  isActive: true,
}];

let recordedCreatePayload: Record<string, unknown> | null = null;
let recordedUpdatePayload: Record<string, unknown> | null = null;

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) } as Response;
}

function renderWithQueryClient(element: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={queryClient}>{element}</QueryClientProvider>);
}

beforeEach(() => {
  recordedCreatePayload = null;
  recordedUpdatePayload = null;
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/contracts" && init?.method === "POST") {
      recordedCreatePayload = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({ ...serviceContracts[0], id: 2, contractNumber: recordedCreatePayload.contractNumber });
    }
    if (url === "/api/contracts/1" && init?.method === "PUT") {
      recordedUpdatePayload = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({ ...serviceContracts[0], ...recordedUpdatePayload });
    }
    if (url.includes("/api/contracts?kind=service")) return jsonResponse(serviceContracts);
    if (url === "/api/projects") return jsonResponse(projects);
    if (url === "/api/sla-policies") return jsonResponse(policies);
    if (url === "/api/cmdb/application-options") return jsonResponse([{ id: "app-1", name: "Ledger Pro", status: "active" }]);
    if (url === "/api/vendors") return jsonResponse([{ id: "vendor-1", name: "Contoso Systems" }]);
    return jsonResponse([]);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("service contracts UI", () => {
  it("renders contract columns, linked project, SLA tier, and lifecycle badge", async () => {
    renderWithQueryClient(<ServiceContractsRegister />);

    expect((await screen.findAllByText("SC-2026-014")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Atlas platform support").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Atlas Upgrade").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Gold Support").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Near Expiry").length).toBeGreaterThan(0);
    expect(screen.getAllByText("01-01-2026").length).toBeGreaterThan(0);
    expect(screen.getAllByText("31-12-2026").length).toBeGreaterThan(0);
    for (const heading of ["Contract #", "Name", "Linked project", "SLA tier", "Start date", "End date", "Days remaining", "Status"]) {
      expect(screen.getAllByText(heading).length).toBeGreaterThan(0);
    }
  });

  it("shows project-linked current and historical coverage in the project view", async () => {
    const historical: ServiceContract = { ...serviceContracts[0], id: 2, contractNumber: "SC-2025-003", contractName: "Previous support", status: "expired" };
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/contracts?kind=service&projectId=project-1")) return jsonResponse([serviceContracts[0], historical]);
      if (url === "/api/sla-policies") return jsonResponse(policies);
      return jsonResponse([]);
    });

    renderWithQueryClient(<SupportSlaWarranty projectId="project-1" />);

    expect(await screen.findByText("Support & SLA warranty")).toBeTruthy();
    expect(screen.getAllByText("Atlas platform support").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Previous support").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
  });

  it("submits the Add Contract form using ISO dates and the service-contract API", async () => {
    renderWithQueryClient(<ServiceContractsRegister />);
    fireEvent.click(await screen.findByRole("button", { name: "Add contract" }));
    fireEvent.change(screen.getByLabelText("Contract number"), { target: { value: "SC-2026-015" } });
    fireEvent.change(screen.getByLabelText("Contract name"), { target: { value: "Database support" } });
    fireEvent.change(screen.getByLabelText("Coverage ends"), { target: { value: "2028-12-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Save contract" }));

    await waitFor(() => expect(recordedCreatePayload).toMatchObject({
      contractNumber: "SC-2026-015",
      contractName: "Database support",
      startDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      endDate: "2028-12-31",
      renewalNoticeDays: 60,
      projectId: null,
      slaPolicyId: null,
      contractType: null,
      vendorName: null,
      seatQuantity: null,
      annualValue: null,
      applicationId: null,
    }));
  });

  it("submits license fields and a linked application when creating a contract", async () => {
    renderWithQueryClient(<ServiceContractsRegister />);
    fireEvent.click(await screen.findByRole("button", { name: "Add contract" }));
    fireEvent.change(screen.getByLabelText("Contract number"), { target: { value: "SC-2026-016" } });
    fireEvent.change(screen.getByLabelText("Contract name"), { target: { value: "Ledger license" } });
    fireEvent.change(screen.getByLabelText("Coverage ends"), { target: { value: "2028-12-31" } });
    fireEvent.change(screen.getByLabelText(/^Contract type · optional$/), { target: { value: "Software license" } });
    fireEvent.change(screen.getByLabelText(/^Vendor \/ supplier · optional$/), { target: { value: "Contoso Systems" } });
    fireEvent.change(screen.getByLabelText(/Seat quantity/), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText(/Annual value/), { target: { value: "1200.50" } });
    fireEvent.click(screen.getByRole("combobox", { name: /Linked application · optional/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Ledger Pro" }));
    fireEvent.click(screen.getByRole("button", { name: "Save contract" }));

    await waitFor(() => expect(recordedCreatePayload).toMatchObject({
      contractType: "Software license",
      vendorName: "Contoso Systems",
      seatQuantity: 25,
      annualValue: "1200.50",
      applicationId: "app-1",
    }));
  });

  it("loads and updates license fields without changing the existing lifecycle status", async () => {
    const contract = {
      ...serviceContracts[0],
      contractType: "Software license",
      vendorName: "Contoso Systems",
      seatQuantity: 25,
      annualValue: "1200.50",
      applicationId: "app-1",
    };
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/contracts/1" && init?.method === "PUT") {
        recordedUpdatePayload = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ ...contract, ...recordedUpdatePayload });
      }
      if (url.includes("/api/contracts?kind=service")) return jsonResponse([contract]);
      if (url === "/api/projects") return jsonResponse(projects);
      if (url === "/api/sla-policies") return jsonResponse(policies);
      if (url === "/api/cmdb/application-options") return jsonResponse([{ id: "app-1", name: "Ledger Pro", status: "active" }]);
      if (url === "/api/vendors") return jsonResponse([{ id: "vendor-1", name: "Contoso Systems" }]);
      return jsonResponse([]);
    });
    renderWithQueryClient(<ServiceContractsRegister />);

    fireEvent.click((await screen.findAllByRole("button", { name: "Edit Atlas platform support" }))[0]);
    await waitFor(() => expect((screen.getByLabelText(/^Contract type · optional$/) as HTMLInputElement).value).toBe("Software license"));
    expect((screen.getByLabelText(/^Vendor \/ supplier · optional$/) as HTMLInputElement).value).toBe("Contoso Systems");
    fireEvent.change(screen.getByLabelText(/Seat quantity/), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save contract" }));

    await waitFor(() => expect(recordedUpdatePayload).toMatchObject({
      contractType: "Software license",
      vendorName: "Contoso Systems",
      seatQuantity: 30,
      annualValue: "1200.50",
      applicationId: "app-1",
    }));
    expect(recordedUpdatePayload).not.toHaveProperty("status");
  });

  it("searches license details and exports those fields in the register CSV", async () => {
    const licensedContract = {
      ...serviceContracts[0],
      id: 2,
      contractNumber: "SC-2026-015",
      contractName: "Ledger license",
      contractType: "Software license",
      vendorName: "Contoso Systems",
      seatQuantity: 25,
      annualValue: "1200.50",
      applicationId: "app-1",
    };
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/contracts?kind=service")) return jsonResponse([serviceContracts[0], licensedContract]);
      if (url === "/api/projects") return jsonResponse(projects);
      if (url === "/api/sla-policies") return jsonResponse(policies);
      if (url === "/api/cmdb/application-options") return jsonResponse([{ id: "app-1", name: "Ledger Pro", status: "active" }]);
      if (url === "/api/vendors") return jsonResponse([{ id: "vendor-1", name: "Contoso Systems" }]);
      return jsonResponse([]);
    });
    renderWithQueryClient(<ServiceContractsRegister />);
    expect(await screen.findAllByText("Ledger Pro")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("Search register"), { target: { value: "Contoso Systems" } });
    expect(await screen.findAllByText("SC-2026-015")).toHaveLength(2);
    expect(screen.queryByText("SC-2026-014")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search register"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("combobox", { name: "Contract type" }));
    fireEvent.click(await screen.findByRole("option", { name: "Software license" }));
    expect(await screen.findAllByText("SC-2026-015")).toHaveLength(2);
    expect(screen.queryByText("SC-2026-014")).toBeNull();

    const createObjectURL = vi.fn(() => "blob:service-contracts");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(anchorClick).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:service-contracts");
    anchorClick.mockRestore();

    const csv = buildServiceContractCsv([licensedContract], {
      contractNumber: "Contract number", contractName: "Contract name", contractType: "Contract type",
      vendor: "Vendor / supplier", seatQuantity: "Seat quantity", annualValue: "Annual value",
      application: "Linked application", project: "Linked project", slaPolicy: "SLA policy",
      startDate: "Start date", endDate: "End date", renewalNoticeDays: "Renewal notice",
      status: "Status", clientId: "Client ID", notes: "Notes",
    }, {
      projectById: new Map([["project-1", "Atlas Upgrade"]]),
      policyById: new Map([["sla-1", "Gold Support"]]),
      applicationById: new Map([["app-1", "Ledger Pro"]]),
    });
    expect(csv).toContain('"Software license","Contoso Systems","25","1200.50","Ledger Pro"');
  });

  it("uses Arabic labels and right-to-left direction when Arabic is selected", async () => {
    localStorage.setItem("assetflow-language", "ar");
    renderWithQueryClient(<LanguageProvider><ServiceContractsRegister /></LanguageProvider>);
    expect((await screen.findByRole("main")).getAttribute("dir")).toBe("rtl");
    expect(screen.getByText("عقود الخدمة")).toBeTruthy();
    localStorage.removeItem("assetflow-language");
  });
});
