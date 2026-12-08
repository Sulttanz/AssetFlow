import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDismissedAlerts,
  getAlertDismissalKey,
  readDismissedAlerts,
  saveDismissedAlerts,
} from "./alert-dismissals";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("alert dismissals", () => {
  it("stores dismissal records separately for each user", () => {
    const key = getAlertDismissalKey({
      type: "warranty",
      assetId: 24,
      title: "Warranty Expiring: Laptop",
    });
    const dismissed = addDismissedAlerts({}, [key], 1_000);

    saveDismissedAlerts("user-a", dismissed);

    expect(readDismissedAlerts("user-a", 1_000)).toEqual({ [key]: 1_000 });
    expect(readDismissedAlerts("user-b", 1_000)).toEqual({});
  });

  it("uses stable target identities and distinguishes changed alert states", () => {
    const dueSoonKey = getAlertDismissalKey({
      type: "ticket",
      ticketId: "ticket-1",
      title: "SLA At Risk: INC-1",
      message: "Due within 2 hours",
    });
    const updatedMessageKey = getAlertDismissalKey({
      type: "ticket",
      ticketId: "ticket-1",
      title: "SLA At Risk: INC-1",
      message: "Due within 1 hour",
    });
    const breachedKey = getAlertDismissalKey({
      type: "ticket",
      ticketId: "ticket-1",
      title: "SLA Breached: INC-1",
      message: "Overdue by 1 hour",
    });

    expect(updatedMessageKey).toBe(dueSoonKey);
    expect(breachedKey).not.toBe(dueSoonKey);
    expect(dueSoonKey).not.toContain("INC-1");
  });

  it("drops expired or invalid stored entries and caps saved records", () => {
    const oldTimestamp = 1_000;
    localStorage.setItem("assetflow-alert-dismissals:v1:user-a", JSON.stringify({
      recent: oldTimestamp,
      old: oldTimestamp - 91 * 24 * 60 * 60 * 1000,
      invalid: "yesterday",
    }));

    expect(readDismissedAlerts("user-a", oldTimestamp)).toEqual({ recent: oldTimestamp });

    const manyEntries = Object.fromEntries(
      Array.from({ length: 505 }, (_, index) => [`alert-${index}`, index + 1]),
    );
    saveDismissedAlerts("user-a", manyEntries);
    expect(Object.keys(readDismissedAlerts("user-a", 505)).length).toBe(500);
  });
});
