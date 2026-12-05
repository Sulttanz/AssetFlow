import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CabAlertStreamStatus from "./cab-alert-stream-status";

const state = vi.hoisted(() => ({ status: "none" }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ cabAlertStatus: state.status }),
}));
vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({ t: (text: string) => text }),
}));

afterEach(() => {
  cleanup();
  state.status = "none";
});

describe("CAB alert stream status", () => {
  it("explains that CAB alerts are paused while ITSM is disabled", () => {
    state.status = "paused";

    render(<CabAlertStreamStatus />);

    expect(screen.getByRole("status").textContent).toContain("CAB alerts are paused");
    expect(screen.getByRole("status").textContent).toContain("ITSM is disabled.");
    expect(screen.getByRole("status").textContent).toContain("the CAB alert stream reconnects.");
  });

  it("distinguishes a reconnect from access checks that remain unavailable", () => {
    const { rerender } = render(<CabAlertStreamStatus />);

    state.status = "reconnecting";
    rerender(<CabAlertStreamStatus />);
    expect(screen.getByRole("status").textContent).toContain("CAB alerts are reconnecting");
    expect(screen.getByRole("status").textContent).toContain("Alerts are not live");

    state.status = "access-check-unavailable";
    rerender(<CabAlertStreamStatus />);
    expect(screen.getByRole("status").textContent).toContain("CAB alert access could not be verified");
    expect(screen.getByRole("status").textContent).toContain("access checks retry");
  });

  it("does not display a paused message while alerts are available", () => {
    render(<CabAlertStreamStatus />);

    expect(screen.queryByTestId("cab-alert-stream-status")).toBeNull();
  });
});
