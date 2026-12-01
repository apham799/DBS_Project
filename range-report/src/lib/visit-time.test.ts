import { describe, expect, it } from "vitest";
import { checkVisit, chicagoInstant, postedLater, visitDays } from "./visit-time";

// Tue Dec 1, 2026, 10:30 AM in Chicago (CST, UTC-6).
const now = new Date("2026-12-01T16:30:00Z");

describe("visitDays", () => {
  it("offers today, yesterday and the 5 days before, in Chicago days", () => {
    const days = visitDays(now);
    expect(days).toHaveLength(7);
    expect(days[0]).toEqual({ key: "2026-12-01", label: "Today" });
    expect(days[1]).toEqual({ key: "2026-11-30", label: "Yesterday" });
    expect(days[2]).toEqual({ key: "2026-11-29", label: "Sun, Nov 29" });
  });

  it("uses Chicago's date, not UTC's, late in the evening", () => {
    // 11:30 PM Monday in Chicago is already Tuesday in UTC.
    expect(visitDays(new Date("2026-12-01T05:30:00Z"))[0].key).toBe("2026-11-30");
  });
});

describe("chicagoInstant", () => {
  it("reads a day and time as Chicago time, in winter and in summer", () => {
    expect(chicagoInstant("2026-11-29", "17:00").toISOString()).toBe("2026-11-29T23:00:00.000Z");
    expect(chicagoInstant("2026-07-04", "08:15").toISOString()).toBe("2026-07-04T13:15:00.000Z");
  });
});

describe("checkVisit", () => {
  it("accepts a time in the last 7 days", () => {
    const v = checkVisit("2026-11-29", "17:00", now);
    expect(v.ok && v.at.toISOString()).toBe("2026-11-29T23:00:00.000Z");
  });
  it("refuses a half-typed time, a time later today, and anything older than 7 days", () => {
    expect(checkVisit("2026-12-01", "", now).ok).toBe(false);
    expect(checkVisit("2026-12-01", "15:00", now)).toEqual({ ok: false, error: expect.stringMatching(/hasn't happened/) });
    expect(checkVisit("2026-11-24", "09:00", now)).toEqual({ ok: false, error: expect.stringMatching(/7 days/) });
  });
});

describe("postedLater", () => {
  it("says when a report was posted well after the visit", () => {
    expect(postedLater("2026-11-29T23:00:00Z", "2026-12-01T16:30:00Z")).toBe("posted Tue");
    expect(postedLater("2026-12-01T14:00:00Z", "2026-12-01T16:30:00Z")).toBe("posted 10:30 AM");
  });
  it("says nothing for a report posted at the time, or without a posting time", () => {
    expect(postedLater("2026-12-01T16:10:00Z", "2026-12-01T16:30:00Z")).toBeNull();
    expect(postedLater("2026-12-01T16:10:00Z", undefined)).toBeNull();
  });
});
