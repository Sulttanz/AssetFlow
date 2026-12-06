import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { KpiTargetsSettingsCard } from "./kpi-targets-card";

const mocks = vi.hoisted(() => ({
  overrides: {} as Record<string, { good: number; warn: number }>,
  request: vi.fn(),
  toast: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("@/lib/queryClient", () => ({
  apiRequest: (...args: unknown[]) => mocks.request(...args),
  queryClient: { invalidateQueries: (...args: unknown[]) => mocks.invalidate(...args) },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

beforeEach(() => {
  mocks.overrides = {};
  mocks.request.mockReset().mockImplementation(async (method: string, _path: string, body?: any) => {
    if (method === "PUT") mocks.overrides = body.overrides;
    return {
      json: async () => ({ overrides: mocks.overrides, targets: {} }),
    };
  });
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
  localStorage.removeItem("assetflow-language");
});

afterEach(() => {
  cleanup();
  localStorage.removeItem("assetflow-language");
});

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LanguageProvider><KpiTargetsSettingsCard /></LanguageProvider>
    </QueryClientProvider>,
  );
}

describe("KPI target settings card", () => {
  it("shows suggested defaults and saves validated administrator thresholds", async () => {
    renderCard();
    await screen.findByTestId("input-kpi-target-incidentSlaCompliance-good");
    expect(screen.getAllByText(/Suggested default/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByTestId("input-kpi-target-incidentSlaCompliance-good"), { target: { value: "96" } });
    fireEvent.change(screen.getByTestId("input-kpi-target-incidentSlaCompliance-warn"), { target: { value: "84" } });
    fireEvent.click(screen.getByTestId("button-save-kpi-targets"));

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("PUT", "/api/system-settings/kpi-targets", {
      overrides: { incidentSlaCompliance: { good: 96, warn: 84 } },
    }));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "KPI targets saved" }));
  });

  it("blocks invalid threshold ordering and translates the controls in Arabic RTL", async () => {
    localStorage.setItem("assetflow-language", "ar");
    renderCard();
    await screen.findByTestId("input-kpi-target-incidentSlaCompliance-good");
    expect(screen.getAllByText(/افتراضي مقترح/).length).toBeGreaterThan(0);
    expect(screen.getByText("الامتثال لاتفاقية مستوى خدمة الحوادث")).toBeTruthy();
    expect(screen.getByTestId("card-kpi-target-settings").getAttribute("dir")).toBe("rtl");

    fireEvent.change(screen.getByTestId("input-kpi-target-incidentSlaCompliance-good"), { target: { value: "70" } });
    fireEvent.change(screen.getByTestId("input-kpi-target-incidentSlaCompliance-warn"), { target: { value: "80" } });
    fireEvent.click(screen.getByTestId("button-save-kpi-targets"));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(mocks.request).not.toHaveBeenCalledWith("PUT", "/api/system-settings/kpi-targets", expect.anything());
  });
});
