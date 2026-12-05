import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CabAlertStreamStatus from "./cab-alert-stream-status";

const state = vi.hoisted(() => ({ paused: false }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ cabAlertsPaused: state.paused }),
}));
vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({ t: (text: string) => text }),
}));

afterEach(() => {
  cleanup();
  state.paused = false;
});

describe("CAB alert stream status", () => {
  it("explains that CAB alerts are paused while ITSM is disabled", () => {
    state.paused = true;

    render(<CabAlertStreamStatus />);

    expect(screen.getByRole("status").textContent).toContain("CAB alerts are paused");
    expect(screen.getByRole("status").textContent).toContain("ITSM is disabled.");
    expect(screen.getByRole("status").textContent).toContain("the CAB alert stream reconnects.");
  });

  it("does not display a paused message while alerts are available", () => {
    render(<CabAlertStreamStatus />);

    expect(screen.queryByTestId("cab-alert-stream-status")).toBeNull();
  });
});
