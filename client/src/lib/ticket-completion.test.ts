import { describe, expect, it } from "vitest";
import { ticketCompletionDates } from "./ticket-completion";

describe("ticket completion dates", () => {
  it("shows real resolution and closure dates when present", () => {
    expect(ticketCompletionDates({
      resolvedAt: "2026-12-01T10:00:00.000Z",
      closedAt: "2026-12-02T10:00:00.000Z",
    })).toEqual({
      resolvedOrCompletedAt: "2026-12-01T10:00:00.000Z",
      closedAt: "2026-12-02T10:00:00.000Z",
    });
  });

  it("uses a service-request completion date without inventing a close date", () => {
    expect(ticketCompletionDates({ completedAt: "2026-12-03T10:00:00.000Z" })).toEqual({
      resolvedOrCompletedAt: "2026-12-03T10:00:00.000Z",
      closedAt: null,
    });
  });

  it("leaves open tickets blank instead of using their updated date", () => {
    expect(ticketCompletionDates({})).toEqual({
      resolvedOrCompletedAt: null,
      closedAt: null,
    });
  });
});
