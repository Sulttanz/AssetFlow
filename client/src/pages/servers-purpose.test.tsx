import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { buildServerPurposeOptions } from "@/lib/server-purpose-options";

const state = vi.hoisted(() => ({
  queryOptions: [] as any[],
  requests: [] as any[],
  servers: [
    { id: "server-1", hostname: "db-01", ipAddress: null, osPlatform: "linux", environment: "production", purpose: "database", cpuRamSpecs: null, location: null, status: "online", createdAt: "2026-01-01", updatedAt: "2026-01-01", hostedApplications: [{ id: "app-1", name: "Finance ERP" }] },
    { id: "server-2", hostname: "legacy-01", ipAddress: null, osPlatform: "linux", environment: "staging", purpose: null, cpuRamSpecs: null, location: null, status: "online", createdAt: "2026-01-01", updatedAt: "2026-01-01", hostedApplications: [] },
    { id: "server-3", hostname: "soc-01", ipAddress: null, osPlatform: "linux", environment: "production", purpose: "soc", cpuRamSpecs: null, location: null, status: "online", createdAt: "2026-01-01", updatedAt: "2026-01-01", hostedApplications: [] },
  ] as any[],
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: any) => {
    state.queryOptions.push(options);
    if (options.queryKey[0] === "/api/servers" && options.queryKey[2] === "applications") return { data: [], isLoading: false };
    if (options.queryKey[0] === "/api/servers") return { data: { data: state.servers, total: state.servers.length, page: 1, pageSize: 20 }, isLoading: false };
    if (options.queryKey[0] === "/api/dropdowns/options/os_platform") return { data: [{ id: "linux", value: "linux", label: "Linux", isActive: true }], isLoading: false };
    if (options.queryKey[0] === "/api/dropdowns/options/server_purpose") return {
      data: [
        { id: "database", value: "database", label: "Database", isActive: true, isSystem: true },
        { id: "message-broker", value: "message-broker", label: "Message Broker", isActive: true },
        { id: "soc", value: "soc", label: "SOC", isActive: false, isSystem: true },
      ],
      isLoading: false,
    };
    if (options.queryKey[0] === "/api/cmdb/application-options") return { data: [{ id: "app-1", name: "Finance ERP", status: "active" }], isLoading: false };
    return { data: undefined, isLoading: false, isError: false };
  },
  useMutation: (options: any) => ({
    mutate: () => {
      void options.mutationFn().then(options.onSuccess).catch(options.onError);
    },
    isPending: false,
  }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { permissions: ["asset_update"] } }) }));
vi.mock("@/hooks/use-table-page-size-preference", () => ({
  useTablePageSizePreference: () => [20, vi.fn()],
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, showAddButton, onAddClick, addButtonText }: any) => (
    <header><h1>{title}</h1>{showAddButton && <button onClick={onAddClick}>{addButtonText}</button>}</header>
  ),
}));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: async (...args: any[]) => {
    state.requests.push(args);
    return { json: async () => ({}) };
  },
  queryClient: { invalidateQueries: vi.fn() },
}));

import Servers from "./servers";

describe("CMDB server purpose UI", () => {
  beforeEach(() => {
    state.queryOptions = [];
    state.requests = [];
    window.history.replaceState({}, "", "/servers");
    localStorage.removeItem("assetflow-language");
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
    localStorage.removeItem("assetflow-language");
    document.documentElement.dir = "ltr";
  });

  it("offers only System Dropdowns purposes and preserves a record's legacy value", () => {
    const options = buildServerPurposeOptions([
      { value: "message-broker", label: "Message Broker", isActive: true },
      { value: "unspecified", label: "Unspecified", isActive: true },
      { value: "retired-role", label: "Retired", isActive: false },
    ], "legacy-role", label => label);
    expect(options).toEqual([
      { value: "message-broker", label: "Message Broker" },
      { value: "legacy-role", label: "legacy-role" },
    ]);
  });

  it("shows no built-in purposes when System Dropdowns has none", () => {
    expect(buildServerPurposeOptions([], null, label => label)).toEqual([]);
    expect(buildServerPurposeOptions([], "database", label => label)).toEqual([{ value: "database", label: "database" }]);
  });

  it("uses persisted labels and does not offer inactive default purposes", () => {
    const options = buildServerPurposeOptions([
      { value: "database", label: "Database Services", isActive: true },
      { value: "soc", label: "SOC", isActive: false },
    ], null, label => label);
    expect(options).toContainEqual({ value: "database", label: "Database Services" });
    expect(options.map(option => option.value)).not.toContain("soc");
  });

  it("shows purpose, hosted applications, and a clear value for older blank records", () => {
    render(<LanguageProvider><Servers /></LanguageProvider>);
    expect(screen.getByText("Database")).toBeTruthy();
    expect(screen.getByText("Finance ERP")).toBeTruthy();
    expect(screen.getAllByText("Unspecified").length).toBeGreaterThan(0);
  });

  it("requests all purpose values using a separate cache key", async () => {
    render(<LanguageProvider><Servers /></LanguageProvider>);
    expect(screen.getByRole("columnheader", { name: "Server Purpose" })).toBeTruthy();
    const purposeQuery = state.queryOptions.find(option => option.queryKey[0] === "/api/dropdowns/options/server_purpose");
    expect(purposeQuery.queryKey[1]).toBe("all");
    await purposeQuery.queryFn();
    expect(state.requests).toContainEqual(["GET", "/api/dropdowns/options/server_purpose?all=true"]);
  });

  it("localizes the purpose control and standard options in Arabic RTL", async () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><Servers /></LanguageProvider>);
    expect(document.documentElement.dir).toBe("rtl");
    expect(screen.getByRole("columnheader", { name: "الغرض من الخادم" })).toBeTruthy();
    expect(screen.getByText("قاعدة بيانات")).toBeTruthy();
  });

  it("keeps server search and API filters aligned through editing, clearing and browser history", async () => {
    window.history.replaceState({}, "", "/servers?search=db&status=offline&criticalOnly=true&osPlatform=linux&environment=production");
    render(<LanguageProvider><Servers /></LanguageProvider>);
    const input = screen.getByRole("textbox", { name: "Search servers" }) as HTMLInputElement;
    const lastListUrl = () => state.queryOptions.filter(option =>
      option.queryKey[0] === "/api/servers" && typeof option.queryKey[1] === "string" && option.queryKey[1].startsWith("/api/servers?"),
    ).at(-1).queryKey[1];
    expect(input.value).toBe("db");
    expect(lastListUrl()).toContain("status=offline");
    expect(lastListUrl()).toContain("criticalOnly=true");
    expect(lastListUrl()).toContain("environment=production");
    fireEvent.change(input, { target: { value: "mail" } });
    expect(new URLSearchParams(window.location.search).get("search")).toBe("mail");
    expect(lastListUrl()).toContain("search=mail");
    fireEvent.change(input, { target: { value: "" } });
    expect(new URLSearchParams(window.location.search).has("search")).toBe(false);
    act(() => window.history.back());
    await waitFor(() => expect(input.value).toBe("mail"));
    expect(lastListUrl()).toContain("search=mail");
    act(() => window.history.forward());
    await waitFor(() => expect(input.value).toBe(""));
    expect(lastListUrl()).not.toContain("search=");
    expect(state.requests).toHaveLength(0);
  });
});
