import { describe, expect, it } from "vitest";
import {
  blackoutOverlapsChange,
  changeCalendarDateRange,
  changeWindowsOverlap,
  getCalendarCollisionIds,
} from "./change-calendar";
import { getBlackoutOverlapDates } from "@shared/change-blackout";

const change = (id: string, scheduledStart: string, scheduledEnd: string) => ({
  id,
  changeNumber: id,
  title: id,
  status: "approved",
  type: "normal",
  scheduledStart,
  scheduledEnd,
  risk: null,
});

describe("change calendar conflict detection", () => {
  it("flags intersecting timed change windows, including windows crossing midnight", () => {
    expect(changeWindowsOverlap(
      { scheduledStart: "2026-11-12T23:30:00.000Z", scheduledEnd: "2026-11-13T00:30:00.000Z" },
      { scheduledStart: "2026-11-13T00:15:00.000Z", scheduledEnd: "2026-11-13T01:00:00.000Z" },
    )).toBe(true);
  });

  it("does not flag adjacent or separate windows on the same day", () => {
    const first = { scheduledStart: "2026-11-12T09:00:00.000Z", scheduledEnd: "2026-11-12T10:00:00.000Z" };
    expect(changeWindowsOverlap(first, {
      scheduledStart: "2026-11-12T10:00:00.000Z",
      scheduledEnd: "2026-11-12T11:00:00.000Z",
    })).toBe(false);
    expect(changeWindowsOverlap(first, {
      scheduledStart: "2026-11-12T14:00:00.000Z",
      scheduledEnd: "2026-11-12T15:00:00.000Z",
    })).toBe(false);
  });

  it("flags any scheduled date covered by an all-day blackout", () => {
    const change = {
      scheduledStart: "2026-11-12T23:30:00.000Z",
      scheduledEnd: "2026-11-13T00:30:00.000Z",
    };
    expect(blackoutOverlapsChange(change, { startDate: "2026-11-13", endDate: "2026-11-15" })).toBe(true);
    expect(blackoutOverlapsChange(change, { startDate: "2026-11-14", endDate: "2026-11-15" })).toBe(false);
  });

  it("returns the exact calendar dates shared by a change and blackout", () => {
    expect(getBlackoutOverlapDates(
      "2026-11-12T23:30:00.000Z",
      "2026-11-15T00:30:00.000Z",
      { startDate: "2026-11-13", endDate: "2026-11-14" },
    )).toEqual({ overlapStartDate: "2026-11-13", overlapEndDate: "2026-11-14" });
  });

  it.each([
    ["UTC", "2026-12-31", "2027-01-01"],
    ["America/Los_Angeles", "2026-12-31", "2026-12-31"],
    ["Pacific/Kiritimati", "2027-01-01", "2027-01-01"],
  ])("assigns a UTC year-boundary change to local calendar dates in %s", (timeZone, startDate, endDate) => {
    expect(changeCalendarDateRange(
      change("CHG-1", "2026-12-31T23:30:00.000Z", "2027-01-01T00:30:00.000Z"),
      timeZone,
    )).toEqual({ startDate, endDate });
  });

  it("keeps local-midnight entries on both viewer days when their UTC dates differ", () => {
    const crossingLocalMidnight = change(
      "CHG-MIDNIGHT",
      "2027-01-01T07:30:00.000Z",
      "2027-01-01T08:30:00.000Z",
    );

    expect(changeCalendarDateRange(crossingLocalMidnight, "America/Los_Angeles")).toEqual({
      startDate: "2026-12-31",
      endDate: "2027-01-01",
    });
  });

  it.each([
    ["America/Los_Angeles", "2027-01-01", false],
    ["Pacific/Kiritimati", "2027-01-01", true],
  ])("compares an all-day blackout with the viewer's calendar date in %s", (timeZone, blackoutDate, overlaps) => {
    const scheduledChange = change(
      "CHG-BOUNDARY",
      "2026-12-31T23:30:00.000Z",
      "2027-01-01T00:30:00.000Z",
    );

    expect(blackoutOverlapsChange(
      scheduledChange,
      { startDate: blackoutDate, endDate: blackoutDate },
      timeZone,
    )).toBe(overlaps);
  });

  it.each(["America/Los_Angeles", "Pacific/Kiritimati"])(
    "keeps timed collision markers consistent in %s",
    (timeZone) => {
      const first = change("CHG-1", "2026-12-31T23:30:00.000Z", "2027-01-01T00:30:00.000Z");
      const second = change("CHG-2", "2027-01-01T00:15:00.000Z", "2027-01-01T01:00:00.000Z");
      const dateRange = changeCalendarDateRange(first, timeZone)!;
      const matchingBlackout = {
        id: "BLACKOUT-1",
        title: "Freeze",
        reason: null,
        startDate: dateRange.startDate,
        endDate: dateRange.startDate,
        createdAt: "",
      };

      expect(getCalendarCollisionIds([first, second], [], timeZone)).toEqual(new Set(["CHG-1", "CHG-2"]));
      expect(getCalendarCollisionIds([first], [matchingBlackout], timeZone)).toEqual(new Set(["CHG-1"]));
    },
  );
});
