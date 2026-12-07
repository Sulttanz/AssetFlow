import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestWizardErrorBoundary } from "./request-wizard";

function BrokenChild(): never {
  throw new Error("employee selection render failed");
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RequestWizardErrorBoundary", () => {
  it("shows the original render error and React component stack inside the dialog", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <RequestWizardErrorBoundary t={key => key} onClose={vi.fn()}>
        <BrokenChild />
      </RequestWizardErrorBoundary>,
    );
    expect(await screen.findByText("employee selection render failed")).toBeTruthy();
    fireEvent.click(screen.getByText("Component details"));
    expect(screen.getByText(/BrokenChild/)).toBeTruthy();
  });
});
