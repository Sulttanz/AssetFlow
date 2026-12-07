import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Applications from "./applications";
import { LanguageProvider } from "@/hooks/use-language";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { permissions: ["asset_create", "asset_update", "cmdb_view"] } }),
}));
vi.mock("@/hooks/use-modules", () => ({
  useModules: () => ({ isModuleEnabled: () => true }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, showAddButton, onAddClick, addButtonText }: any) => (
    <header><h1>{title}</h1>{showAddButton && <button onClick={onAddClick}>{addButtonText}</button>}</header>
  ),
}));
vi.mock("@/components/cmdb/configuration-documents", () => ({ ConfigurationDocuments: () => null }));

const application = {
  id: "application-1",
  name: "Finance Suite",
  description: "Payroll and month-end processing",
  category: "finance",
  vendor: "Example Vendor",
  businessOwner: null,
  businessOwnerName: null,
  technicalOwner: "employee-1",
  technicalOwnerName: "Amina Khan",
  additionalTechnicalOwnerIds: ["employee-2"],
  additionalTechnicalOwnerNames: ["Omar Saleh"],
  technicalOwnerNames: ["Amina Khan", "Omar Saleh"],
  accessReviewCadence: "annual",
  hostingType: "saas",
  applicationUrl: "https://finance.example.test",
  authenticationMethod: "entra_saml_sso",
  dataClassification: "confidential",
  criticalityRating: "P1",
  criticalityRationale: "Required for salary payments and regulatory close.",
  rto: "4 hours",
  rpo: "30 minutes",
  status: "active",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const hostedServer = {
  id: "server-1",
  hostname: "payroll-db-01",
  ipAddress: "10.0.0.12",
  purpose: "Database",
  environment: "production",
  status: "offline",
  osPlatform: "Linux",
  location: "DC-1",
  criticalityRating: "critical",
  criticalityRationale: "Stores payroll transactions.",
  rto: "2 hours",
  rpo: "15 minutes",
  statusHistory: [{
    id: "status-event-1",
    previousStatus: "online",
    newStatus: "offline",
    reasonCategory: "incident",
    reasonNotes: "Storage controller outage",
    actorSnapshot: "Infrastructure Admin",
    occurredAt: "2026-12-02T10:00:00.000Z",
  }],
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
        queryFn: async ({ queryKey }) => {
          const response = await fetch(String(queryKey[0]));
          if (!response.ok) throw new Error("Failed to load fixture");
          return response.json();
        },
      },
    },
  });
  const view = render(<QueryClientProvider client={client}><LanguageProvider><Applications /></LanguageProvider></QueryClientProvider>);
  return { ...view, client };
}

beforeEach(() => {
  localStorage.removeItem("assetflow-language");
  mocks.request.mockReset().mockResolvedValue({});
  mocks.toast.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem("assetflow-language");
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "en";
});

function stubCatalogFetch() {
  const requestedUrls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.startsWith("/api/applications?")) {
      return new Response(JSON.stringify({ data: [application], total: 1, page: 1, pageSize: 20 }), { status: 200 });
    }
    if (url === `/api/applications/${application.id}`) return new Response(JSON.stringify(application), { status: 200 });
    if (url === "/api/dropdowns/options/application_category") {
      return new Response(JSON.stringify([{ id: "category-1", value: "finance", label: "Finance", isActive: true }]), { status: 200 });
    }
    if (url === "/api/dropdowns/options/server_purpose") return new Response(JSON.stringify([]), { status: 200 });
    if (url === "/api/employees") return new Response(JSON.stringify([
      { id: "employee-1", firstName: "Amina", lastName: "Khan", employeeId: "E-1", status: "active" },
      { id: "employee-2", firstName: "Omar", lastName: "Saleh", employeeId: "E-2", status: "active" },
    ]), { status: 200 });
    if (url.includes("/servers")) return new Response(JSON.stringify([hostedServer]), { status: 200 });
    return new Response(JSON.stringify([]), { status: 200 });
  }));
  return requestedUrls;
}

describe("Applications Catalog enterprise metadata", () => {
  it("searches descriptions and sends the P1 critical filter to the API", async () => {
    const requestedUrls = stubCatalogFetch();
    const { client } = renderPage();
    expect(await screen.findByText("Payroll and month-end processing")).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: "Search applications" }), { target: { value: "Payroll" } });
    await waitFor(() => expect(requestedUrls.some(url => new URL(url, "http://localhost").searchParams.get("search") === "Payroll")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "Critical Applications · P1" }));
    await waitFor(() => expect(requestedUrls.some(url => new URL(url, "http://localhost").searchParams.get("criticalOnly") === "true")).toBe(true));
    client.clear();
  });

  it("shows application metadata in the detail view and provides all fields in the edit form", async () => {
    const requestedUrls = stubCatalogFetch();
    const { client } = renderPage();
    expect(await screen.findByText("Finance Suite")).toBeTruthy();
    expect(screen.getByText(/RTO: 4 hours/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View details for Finance Suite" }));
    expect((await screen.findAllByText("Payroll and month-end processing")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("https://finance.example.test")).toBeTruthy();
    expect(screen.getByText("Required for salary payments and regulatory close.")).toBeTruthy();
    expect(screen.getByText(/RTO: 4 hours · RPO: 30 minutes/)).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toContain("Critical application may be impacted by unavailable infrastructure.");
    await waitFor(() => expect(requestedUrls).toContain(`/api/applications/${application.id}/servers`));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Hosted Infrastructure (1)" }), { button: 0 });
    expect(await screen.findByText("Stores payroll transactions.")).toBeTruthy();
    expect(await screen.findByText(/Storage controller outage/)).toBeTruthy();
    expect(await screen.findByText("Infrastructure Admin")).toBeTruthy();

    client.clear();
    cleanup();
    stubCatalogFetch();
    const editClient = renderPage().client;
    await screen.findByText("Finance Suite");
    fireEvent.click(screen.getByRole("button", { name: "Edit Finance Suite" }));
    expect(await screen.findByLabelText("Description")).toBeTruthy();
    expect(screen.getByLabelText("Application URL / Endpoint")).toBeTruthy();
    expect(screen.getByText("Authentication / SSO Method")).toBeTruthy();
    expect(screen.getByText("Data Classification")).toBeTruthy();
    expect(screen.getByLabelText("Criticality Rationale / Business Impact")).toBeTruthy();
    expect(screen.getByLabelText("RTO")).toBeTruthy();
    expect(screen.getByLabelText("RPO")).toBeTruthy();
    expect(screen.getByText("Omar Saleh")).toBeTruthy();
    expect(screen.getAllByText("Annual").length).toBeGreaterThanOrEqual(1);
    editClient.clear();
  });

  it("localizes application metadata controls and sets RTL direction in Arabic", async () => {
    localStorage.setItem("assetflow-language", "ar");
    stubCatalogFetch();
    const { client } = renderPage();
    const page = await screen.findByText("التطبيقات الحرجة · P1");
    expect(page.closest("[dir='rtl']")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "إضافة تطبيق" }));
    expect((await screen.findByRole("dialog")).getAttribute("dir")).toBe("rtl");
    expect(await screen.findByLabelText("الوصف")).toBeTruthy();
    expect(screen.getByLabelText("رابط التطبيق / نقطة النهاية")).toBeTruthy();
    expect(screen.getByText("طريقة المصادقة / الدخول الموحد")).toBeTruthy();
    expect(screen.getByText("تصنيف البيانات")).toBeTruthy();
    expect(screen.getByLabelText("مبررات الأهمية / أثر العمل")).toBeTruthy();
    expect(await screen.findByLabelText("زمن الاستعادة المستهدف")).toBeTruthy();
    expect(screen.getByLabelText("نقطة الاستعادة المستهدفة")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "إلغاء" }));
    fireEvent.click(screen.getByRole("button", { name: "عرض تفاصيل Finance Suite" }));
    expect((await screen.findByRole("alert")).textContent).toContain("قد يتأثر التطبيق الحرج بسبب تعطل البنية التحتية.");
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /البنية التحتية المستضافة/ }), { button: 0 });
    expect(await screen.findByText("سجل الحالة والانقطاع")).toBeTruthy();
    client.clear();
  });
});
