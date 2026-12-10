import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { ChangeCatalogSection } from "./change-catalog-section";

const state = vi.hoisted(() => ({ submittedItem: null as Record<string, unknown> | null }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("change catalog classification settings", () => {
  it("saves priority and the requester override setting from the management form", async () => {
    state.submittedItem = null;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        state.submittedItem = JSON.parse(String(init.body));
        return { ok: true, json: async () => ({ id: "custom-change", ...state.submittedItem }) };
      }
      return { ok: true, json: async () => ({ items: [], canManage: true }) };
    }));
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangeCatalogSection canManage /></QueryClientProvider>);

    await user.click(await screen.findByRole("button", { name: "Add change item" }));
    const dialog = await screen.findByRole("dialog", { name: "Add change catalog item" });
    await user.type(within(dialog).getByLabelText("Title"), "Custom platform migration");
    await user.type(within(dialog).getByLabelText("Risk / impact summary"), "Some users may see a brief interruption.");
    await user.type(within(dialog).getByLabelText("Description"), "Migrate the internal platform.");
    await user.selectOptions(within(dialog).getByLabelText("Priority"), "high");
    await user.click(within(dialog).getByRole("checkbox", {
      name: "Allow requester to edit Change type, Priority, and Risk",
    }));
    await user.click(within(dialog).getByRole("button", { name: "Create change item" }));

    await vi.waitFor(() => expect(state.submittedItem).not.toBeNull());
    expect(state.submittedItem).toMatchObject({
      title: "Custom platform migration",
      priority: "high",
      allowClassificationOverride: true,
    });
  });
});
