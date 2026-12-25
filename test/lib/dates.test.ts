import { afterEach, describe, expect, it, vi } from "vitest";
import { billingDate, dayInSG, isRealDay, monthInSG, todayInSG } from "@/lib/dates";

describe("dates in Singapore", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("is already the 1st in Singapore while UTC is still on the 30th", () => {
    // 16:30 UTC on 30 Sep is 00:30 on 1 Oct in Singapore (UTC+8): the case where
    // a billing run using UTC dates would bill the wrong month.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T16:30:00Z"));
    expect(todayInSG()).toBe("2026-10-01");
    expect(monthInSG()).toBe("2026-10");
  });

  it("agrees with UTC once both are past midnight", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T08:00:00Z"));
    expect(todayInSG()).toBe("2026-09-30");
    expect(monthInSG()).toBe("2026-09");
  });

  it("places a stored moment on its Singapore day", () => {
    expect(dayInSG("2026-09-15T20:00:00Z")).toBe("2026-09-16");
    expect(dayInSG("2026-09-15T15:59:59Z")).toBe("2026-09-15");
  });

  it("turns the year in Singapore first", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T16:00:00Z"));
    expect(monthInSG()).toBe("2027-01");
  });
});

describe("billingDate", () => {
  it("is the start day in that month, or its last day when it is shorter", () => {
    expect(billingDate("2026-03", "2026-01-31")).toBe("2026-03-31");
    expect(billingDate("2026-02", "2026-01-31")).toBe("2026-02-28");
    expect(billingDate("2028-02", "2026-01-31")).toBe("2028-02-29");
    expect(billingDate("2026-04", "2026-01-04")).toBe("2026-04-04");
  });

  it("is the bare month without a start day", () => {
    for (const none of [undefined, null, "", "2026-01"]) expect(billingDate("2026-04", none)).toBe("2026-04");
  });
});

describe("isRealDay", () => {
  it("knows a day on the calendar", () => {
    expect(["2026-12-31", "2028-02-29"].map(isRealDay)).toEqual([true, true]);
  });

  it("is false, and never throws, for a day that is not one", () => {
    // Asking for the ISO form of 2026-13-01 throws, which a form reading a date as
    // it is typed cannot afford and an API answers with a 500.
    const not = ["2026-02-30", "2026-13-01", "2026-00-10", "2026-01-32", "2026-01-00", "2026-1-1", "", null, 20260101];
    expect(not.map(isRealDay)).toEqual(not.map(() => false));
  });
});
