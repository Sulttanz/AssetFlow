import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboundEmailSettingsCard } from "./outbound-email-settings-card";

const state = vi.hoisted(() => ({
  canManage: true,
  settings: {} as any,
  apiRequest: vi.fn(),
  invalidateQueries: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: state.settings,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useMutation: (config: any) => ({
    mutate: (value: unknown) => {
      void config.mutationFn(value)
        .then((result: unknown) => config.onSuccess?.(result))
        .catch((error: Error) => config.onError?.(error));
    },
    isPending: false,
  }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useHasPermission: () => state.canManage,
}));

vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({
    language: "en",
    t: (text: string) => text,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: state.toast }),
}));

vi.mock("@/lib/queryClient", () => ({
  apiRequest: (...args: unknown[]) => state.apiRequest(...args),
  queryClient: { invalidateQueries: (...args: unknown[]) => state.invalidateQueries(...args) },
}));

function settingsWithLegacyRecipients() {
  return {
    enabled: false,
    host: "",
    port: 587,
    securityMode: "starttls",
    username: "",
    fromName: "",
    fromEmail: "",
    replyToEmail: "",
    applicationBaseUrl: "",
    hasPassword: false,
    status: "not_configured",
    lastTestAt: null,
    lastTestStatus: "never",
    lastTestMessage: null,
    alertCategories: {
      incidentSla: false,
      serviceRequests: false,
      criticalOverdue: false,
      offboarding: false,
    },
    offboardingRecipients: {
      employee: { enabled: true, emails: ["employee-extra@example.test"] },
      hr: { enabled: true, emails: ["hr@example.test"] },
      manager: { enabled: true, emails: ["manager-extra@example.test"] },
      itManagement: { enabled: true, emails: ["it-extra@example.test"] },
      department: { enabled: false, emails: ["department-extra@example.test"] },
    },
  };
}

beforeEach(() => {
  state.canManage = true;
  state.settings = settingsWithLegacyRecipients();
  state.apiRequest.mockReset().mockResolvedValue({ json: async () => state.settings });
  state.invalidateQueries.mockReset().mockResolvedValue(undefined);
  state.toast.mockReset();
});

afterEach(() => cleanup());

describe("Outbound email offboarding recipients", () => {
  it("shows automatic recipient toggles with only HR and CC address lists", async () => {
    const { container } = render(<OutboundEmailSettingsCard />);

    const hrList = await screen.findByLabelText("HR email addresses") as HTMLTextAreaElement;
    const ccList = screen.getByLabelText("Additional / CC recipients") as HTMLTextAreaElement;
    expect(hrList.value).toBe("hr@example.test");
    expect(ccList.value.split("\n").sort()).toEqual([
      "department-extra@example.test",
      "employee-extra@example.test",
      "it-extra@example.test",
      "manager-extra@example.test",
    ]);
    expect(container.querySelectorAll('[role="switch"][aria-label^="Enable recipient group:"]')).toHaveLength(5);
    expect(screen.queryByText("Additional email addresses")).toBeNull();
    expect(container.querySelectorAll("textarea")).toHaveLength(2);
  });

  it("parses comma-separated lists, deduplicates addresses, and saves canonical groups", async () => {
    const user = userEvent.setup();
    render(<OutboundEmailSettingsCard />);
    const hrList = await screen.findByLabelText("HR email addresses");
    const ccList = screen.getByLabelText("Additional / CC recipients");

    fireEvent.change(hrList, { target: { value: "hr-one@example.test, hr-two@example.test" } });
    fireEvent.change(ccList, { target: { value: "extra@example.test, EXTRA@example.test\nother@example.test" } });
    await user.click(screen.getByRole("switch", { name: "Enable recipient group: Departing employee" }));
    await user.click(screen.getByRole("button", { name: "Save email settings" }));

    await waitFor(() => expect(state.apiRequest).toHaveBeenCalledWith(
      "PUT",
      "/api/system-settings/email",
      expect.objectContaining({
        offboardingRecipients: {
          employee: { enabled: false, emails: [] },
          hr: { enabled: true, emails: ["hr-one@example.test", "hr-two@example.test"] },
          manager: { enabled: true, emails: [] },
          itManagement: { enabled: true, emails: [] },
          department: { enabled: false, emails: [] },
          ccEmails: ["extra@example.test", "other@example.test"],
        },
      }),
    ));
  });

  it("keeps recipient settings hidden from non-administrators", () => {
    state.canManage = false;
    render(<OutboundEmailSettingsCard />);
    expect(screen.queryByTestId("card-outbound-email")).toBeNull();
  });
});
