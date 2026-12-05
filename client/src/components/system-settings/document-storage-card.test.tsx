import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentStorageCard } from "./document-storage-card";

const state = vi.hoisted(() => ({
  language: "en" as "en" | "ar",
  canManage: true,
  status: {
    data: {
      mode: "auto" as const,
      localPath: "/var/lib/assetflow/uploads",
      effectiveBackend: "local" as const,
      resolvedPath: "/var/lib/assetflow/uploads",
      freeBytes: 1024 ** 3,
      totalBytes: 2 * 1024 ** 3,
      cloudAvailable: false,
      localPathAvailable: true,
    },
    isLoading: false,
    isError: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  testMutation: {
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    data: undefined as undefined | { path: string; freeBytes: number; totalBytes: number },
    error: null as Error | null,
  },
  saveMutation: {
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    error: null as Error | null,
  },
}));

vi.mock("@/hooks/use-auth", () => ({
  useHasPermission: () => state.canManage,
}));

vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({
    language: state.language,
    t: (text: string) => text,
  }),
}));

vi.mock("@/hooks/use-document-storage", () => ({
  useDocumentStorageStatus: () => state.status,
  useTestDocumentStoragePath: () => state.testMutation,
  useSaveDocumentStorage: () => state.saveMutation,
}));

beforeEach(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  HTMLElement.prototype.scrollIntoView = () => undefined;
  state.language = "en";
  state.canManage = true;
  state.status.data = {
    mode: "auto",
    localPath: "/var/lib/assetflow/uploads",
    effectiveBackend: "local",
    resolvedPath: "/var/lib/assetflow/uploads",
    freeBytes: 1024 ** 3,
    totalBytes: 2 * 1024 ** 3,
    cloudAvailable: false,
    localPathAvailable: true,
  };
  state.status.isLoading = false;
  state.status.isError = false;
  state.status.error = null;
  state.testMutation.data = undefined;
  state.testMutation.error = null;
  state.saveMutation.error = null;
  state.testMutation.mutate.mockClear();
  state.saveMutation.mutate.mockClear();
});

afterEach(() => cleanup());

describe("Document & Backup Evidence Storage settings", () => {
  it("shows the live local backend and path controls for system administrators", () => {
    render(<DocumentStorageCard />);

    expect(screen.getByText("Document & Backup Evidence Storage")).toBeTruthy();
    expect(screen.getByText("Local / Network Path (Offline Ready)")).toBeTruthy();
    expect(screen.getByText("/var/lib/assetflow/uploads")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Test Path/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Save/ })).toBeTruthy();
    expect(screen.getByText(/work 100% offline/)).toBeTruthy();
  });

  it("renders Arabic copy with right-to-left direction", () => {
    state.language = "ar";
    render(<DocumentStorageCard />);

    expect(screen.getByTestId("card-document-storage").getAttribute("dir")).toBe("rtl");
    expect(screen.getByText("تخزين المستندات وأدلة النسخ الاحتياطي")).toBeTruthy();
    expect(screen.getByText("مسار محلي / شبكي (جاهز للعمل دون اتصال)")).toBeTruthy();
    expect(screen.getByText(/تعمل مجلدات Ubuntu المحلية/)).toBeTruthy();
  });

  it("does not render storage controls for non-administrators", () => {
    state.canManage = false;
    render(<DocumentStorageCard />);
    expect(screen.queryByTestId("card-document-storage")).toBeNull();
  });

  it("lets an administrator select Cloud and submit it for live server validation", async () => {
    const user = userEvent.setup();
    render(<DocumentStorageCard />);

    await user.click(screen.getByRole("combobox", { name: "Storage mode" }));
    await user.click(screen.getByRole("option", { name: "Cloud Storage" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(state.saveMutation.mutate).toHaveBeenCalledWith(
      { mode: "cloud", localPath: "/var/lib/assetflow/uploads" },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });
});
