import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildChangeCalendarCsv,
  blackoutOverlapsChange,
  changeCalendarDateRange,
  changeWindowsOverlap,
  getCalendarCollisionIds,
} from "./change-calendar";
import ChangeCalendar from "./change-calendar";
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

const daylightSavingCases = [
  {
    zone: "America/New_York",
    transition: "spring-forward",
    scheduledStart: "2026-03-08T04:30:00.000Z",
    scheduledEnd: "2026-03-08T07:30:00.000Z",
    transitionWindowStart: "2026-03-08T06:55:00.000Z",
    transitionWindowEnd: "2026-03-08T07:05:00.000Z",
    localStartDate: "2026-03-07",
    localEndDate: "2026-03-08",
  },
  {
    zone: "America/New_York",
    transition: "fall-back",
    scheduledStart: "2026-11-01T03:30:00.000Z",
    scheduledEnd: "2026-11-01T07:30:00.000Z",
    transitionWindowStart: "2026-11-01T05:55:00.000Z",
    transitionWindowEnd: "2026-11-01T06:05:00.000Z",
    localStartDate: "2026-10-31",
    localEndDate: "2026-11-01",
  },
  {
    zone: "Europe/Berlin",
    transition: "spring-forward",
    scheduledStart: "2026-03-28T22:30:00.000Z",
    scheduledEnd: "2026-03-29T02:30:00.000Z",
    transitionWindowStart: "2026-03-29T00:55:00.000Z",
    transitionWindowEnd: "2026-03-29T01:05:00.000Z",
    localStartDate: "2026-03-28",
    localEndDate: "2026-03-29",
  },
  {
    zone: "Europe/Berlin",
    transition: "fall-back",
    scheduledStart: "2026-10-24T21:30:00.000Z",
    scheduledEnd: "2026-10-25T02:30:00.000Z",
    transitionWindowStart: "2026-10-25T00:55:00.000Z",
    transitionWindowEnd: "2026-10-25T01:05:00.000Z",
    localStartDate: "2026-10-24",
    localEndDate: "2026-10-25",
  },
] as const;

const originalTimezone = process.env.TZ;
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let renderedQueryClient: QueryClient | undefined;

afterEach(() => {
  cleanup();
  renderedQueryClient?.clear();
  renderedQueryClient = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});

describe("change calendar conflict detection", () => {
  it("exports only the selected dates with scheduled windows and blackout conflicts", () => {
    const plannedChanges = [
      change("CHG-1", "2026-11-12T23:30:00.000Z", "2026-11-13T00:30:00.000Z"),
      change("CHG-2", "2026-11-13T00:15:00.000Z", "2026-11-13T01:00:00.000Z"),
      change("CHG-OUTSIDE", "2026-11-14T09:00:00.000Z", "2026-11-14T10:00:00.000Z"),
    ];
    const blackouts = [
      {
        id: "BLACKOUT-1",
        title: "Release freeze",
        reason: 'Quarter-end, "restricted"',
        startDate: "2026-11-13",
        endDate: "2026-11-14",
        createdAt: "",
      },
      {
        id: "BLACKOUT-OUTSIDE",
        title: "Later freeze",
        reason: null,
        startDate: "2026-11-20",
        endDate: "2026-11-21",
        createdAt: "",
      },
    ];

    const csv = buildChangeCalendarCsv(plannedChanges, blackouts, "2026-11-12", "2026-11-13", "UTC");

    expect(csv).toContain('"CHG-1"');
    expect(csv).toContain('"12-11-2026 23:30:00"');
    expect(csv).toContain('"13-11-2026 00:30:00"');
    expect(csv).toContain('Blackout Release freeze (13-11-2026–13-11-2026): Quarter-end, ""restricted""');
    expect(csv).toContain('"Overlapping change CHG-2; Blackout Release freeze');
    expect(csv).toContain('"CHG-2"');
    expect(csv).toContain('"Quarter-end, ""restricted"""');
    expect(csv).not.toContain("CHG-OUTSIDE");
    expect(csv).not.toContain("BLACKOUT-OUTSIDE");
  });

  it("requests the chosen range and downloads it for calendar managers only", async () => {
    const calendarResponse = {
      changes: [change("CHG-EXPORT", "2026-12-12T10:00:00.000Z", "2026-12-12T11:00:00.000Z")],
      blackouts: [],
    };
    const fetchCalendar = vi.fn(async () => new Response(JSON.stringify(calendarResponse), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchCalendar);
    const createObjectURL = vi.fn(() => "blob:calendar-export");
    const nativeUrl = URL;
    const mockedUrl = Object.assign(class extends nativeUrl {}, {
      createObjectURL,
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal("URL", mockedUrl);
    const downloadClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(createElement(
      QueryClientProvider,
      { client: renderedQueryClient },
      createElement(ChangeCalendar, { canManage: true }),
    ));

    fireEvent.change(await screen.findByLabelText("Export from"), { target: { value: "2026-12-10" } });
    fireEvent.change(screen.getByLabelText("Export through"), { target: { value: "2026-12-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Export selected range" }));

    await vi.waitFor(() => expect(fetchCalendar).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());
    expect(fetchCalendar.mock.calls[1][0]).toContain("from=2026-12-10&to=2026-12-15");
    expect(downloadClick).toHaveBeenCalledOnce();
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Export selected range" }).hasAttribute("disabled")).toBe(false);
  });

  it("does not expose range export controls to viewers without calendar management access", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ changes: [], blackouts: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
    renderedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(createElement(
      QueryClientProvider,
      { client: renderedQueryClient },
      createElement(ChangeCalendar, { canManage: false }),
    ));

    expect(screen.queryByLabelText("Export from")).toBeNull();
    expect(screen.queryByRole("button", { name: "Export selected range" })).toBeNull();
  });

  it.each([
    ["America/Los_Angeles", "2026-12-30", "2026-12-31"],
    ["Pacific/Kiritimati", "2026-12-31", "2026-12-30"],
  ])("renders the timed change and its collision on the correct day in %s", async (timeZone, expectedDate, otherDate) => {
    process.env.TZ = timeZone;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));

    const changes = [
      change("CHG-TZ-1", "2026-12-31T00:15:00.000Z", "2026-12-31T00:45:00.000Z"),
      change("CHG-TZ-2", "2026-12-31T00:30:00.000Z", "2026-12-31T01:00:00.000Z"),
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ changes, blackouts: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
    renderedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(createElement(
      QueryClientProvider,
      { client: renderedQueryClient },
      createElement(ChangeCalendar, { canManage: false }),
    ));

    const expectedCell = document.querySelector(`[data-calendar-date="${expectedDate}"]`);
    expect(expectedCell).not.toBeNull();
    const collisionWarning = await within(expectedCell as HTMLElement)
      .findByLabelText("Collision: overlaps change CHG-TZ-2");
    expect(collisionWarning.closest("a")?.getAttribute("title")).toContain("Collision: overlaps change CHG-TZ-2");
    expect(document.querySelector(`[data-calendar-date="${otherDate}"]`)?.textContent).not.toContain("CHG-TZ-1");
  });

  it.each([
    ["America/Los_Angeles", ["2026-12-31", "2027-01-01"], ["2026-12-30", "2027-01-02"]],
    ["Pacific/Kiritimati", ["2026-12-31", "2027-01-01"], ["2027-01-02"]],
  ] as const)(
    "renders blackout warnings only on covered local days in %s",
    async (timeZone, coveredDates, uncoveredDates) => {
      process.env.TZ = timeZone;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));

      const changes = [
        change("CHG-TZ-BLACKOUT", "2026-12-31T00:15:00.000Z", "2027-01-03T00:15:00.000Z"),
      ];
      const blackouts = [{
        id: "BLACKOUT-TZ-RANGE",
        title: "Year-end freeze",
        reason: null,
        startDate: "2026-12-31",
        endDate: "2027-01-01",
        createdAt: "2026-12-01T00:00:00.000Z",
      }];
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ changes, blackouts }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })));
      renderedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      render(createElement(
        QueryClientProvider,
        { client: renderedQueryClient },
        createElement(ChangeCalendar, { canManage: false }),
      ));

      for (const date of coveredDates) {
        const cell = document.querySelector(`[data-calendar-date="${date}"]`) as HTMLElement;
        const event = await within(cell).findByRole("link", { name: /CHG-TZ-BLACKOUT/ });
        expect(within(event).getByLabelText("Collision: blackout Year-end freeze")).toBeTruthy();
      }

      for (const date of uncoveredDates) {
        const cell = document.querySelector(`[data-calendar-date="${date}"]`) as HTMLElement;
        const event = await within(cell).findByRole("link", { name: /CHG-TZ-BLACKOUT/ });
        expect(within(event).queryByLabelText("Collision: blackout Year-end freeze")).toBeNull();
      }
    },
  );

  it("changes event dates, times, and blackout markers without changing stored timestamps", async () => {
    process.env.TZ = "America/Los_Angeles";
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));

    const changes = [
      change("CHG-TZ-SHARED", "2026-12-31T23:30:00.000Z", "2027-01-01T00:30:00.000Z"),
    ];
    const blackouts = [{
      id: "BLACKOUT-TZ",
      title: "New Year freeze",
      reason: null,
      startDate: "2027-01-01",
      endDate: "2027-01-01",
      createdAt: "2026-12-01T00:00:00.000Z",
    }];
    const fetchCalendar = vi.fn(async () => new Response(JSON.stringify({ changes, blackouts }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchCalendar);
    renderedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(createElement(
      QueryClientProvider,
      { client: renderedQueryClient },
      createElement(ChangeCalendar, { canManage: false }),
    ));

    const timezone = screen.getByRole("combobox", { name: "Calendar timezone" });
    expect(timezone.textContent).toContain("America/Los_Angeles");
    const losAngelesCell = document.querySelector('[data-calendar-date="2026-12-31"]') as HTMLElement;
    const losAngelesEvent = await within(losAngelesCell).findByRole("link", { name: /CHG-TZ-SHARED/ });
    expect(losAngelesEvent.getAttribute("title")).toContain("3:30 PM–4:30 PM");
    expect(within(losAngelesEvent).queryByLabelText("Collision")).toBeNull();

    fireEvent.keyDown(timezone, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Europe/Paris" }));

    const parisCell = document.querySelector('[data-calendar-date="2027-01-01"]') as HTMLElement;
    const parisEvent = await within(parisCell).findByRole("link", { name: /CHG-TZ-SHARED/ });
    expect(parisEvent.getAttribute("title")).toContain("12:30 AM–1:30 AM");
    expect(within(parisEvent).getByLabelText("Collision: blackout New Year freeze")).toBeTruthy();
    expect(parisEvent.getAttribute("title")).toContain("Collision: blackout New Year freeze");
    expect(document.querySelector('[data-calendar-date="2026-12-31"]')?.textContent).not.toContain("CHG-TZ-SHARED");
    expect(changes[0].scheduledStart).toBe("2026-12-31T23:30:00.000Z");
    expect(changes[0].scheduledEnd).toBe("2027-01-01T00:30:00.000Z");
    expect(fetchCalendar).toHaveBeenCalledTimes(1);
  });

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

  it.each(daylightSavingCases)(
    "preserves local date ranges and blackout conflicts during $zone $transition",
    ({
      zone,
      scheduledStart,
      scheduledEnd,
      transitionWindowStart,
      transitionWindowEnd,
      localStartDate,
      localEndDate,
    }) => {
      const scheduledChange = change("CHG-DST", scheduledStart, scheduledEnd);
      const changeAcrossTransition = change("CHG-DST-OVERLAP", transitionWindowStart, transitionWindowEnd);
      const dayAfterEnd = new Date(`${localEndDate}T00:00:00.000Z`);
      dayAfterEnd.setUTCDate(dayAfterEnd.getUTCDate() + 1);
      const dayAfterEndDate = dayAfterEnd.toISOString().slice(0, 10);

      expect(changeCalendarDateRange(scheduledChange, zone)).toEqual({
        startDate: localStartDate,
        endDate: localEndDate,
      });
      expect(blackoutOverlapsChange(
        scheduledChange,
        { startDate: localStartDate, endDate: localStartDate },
        zone,
      )).toBe(true);
      expect(blackoutOverlapsChange(
        scheduledChange,
        { startDate: localEndDate, endDate: localEndDate },
        zone,
      )).toBe(true);
      expect(blackoutOverlapsChange(
        scheduledChange,
        { startDate: dayAfterEndDate, endDate: dayAfterEndDate },
        zone,
      )).toBe(false);
      expect(getCalendarCollisionIds([scheduledChange, changeAcrossTransition], [], zone)).toEqual(
        new Set(["CHG-DST", "CHG-DST-OVERLAP"]),
      );
      expect(getCalendarCollisionIds(
        [scheduledChange],
        [{ startDate: localEndDate, endDate: localEndDate }],
        zone,
      )).toEqual(new Set(["CHG-DST"]));
    },
  );

  it("does not mark separate occurrences of the repeated fall-back hour as a timed collision", () => {
    const firstOccurrence = change(
      "CHG-EDT",
      "2026-11-01T05:15:00.000Z",
      "2026-11-01T05:45:00.000Z",
    );
    const secondOccurrence = change(
      "CHG-EST",
      "2026-11-01T06:15:00.000Z",
      "2026-11-01T06:45:00.000Z",
    );

    expect(changeCalendarDateRange(firstOccurrence, "America/New_York")).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-01",
    });
    expect(changeCalendarDateRange(secondOccurrence, "America/New_York")).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-01",
    });
    expect(changeWindowsOverlap(firstOccurrence, secondOccurrence)).toBe(false);
    expect(getCalendarCollisionIds(
      [firstOccurrence, secondOccurrence],
      [],
      "America/New_York",
    )).toEqual(new Set());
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
