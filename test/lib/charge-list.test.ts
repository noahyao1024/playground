import { describe, expect, it } from "vitest";
import { chargeDate, findCharges, isPageKey, pageOf, sortCharges } from "@/lib/charge-list";
import type { ChargeRecord } from "@/lib/store";

const book = {
  subscribers: [{ id: "ann", name: "Ann" }, { id: "bea", name: "Bea" }],
  services: [
    { id: "chat", name: "Chat", monthly_cost: 20, currency: "USD" as const },
    { id: "video", name: "Video", monthly_cost: 10, currency: "SGD" as const },
  ],
  subscriptions: [
    { id: "1", subscriber_id: "ann", service_id: "chat", start_date: "2026-01-31", active: true },
    { id: "2", subscriber_id: "bea", service_id: "video", start_date: "2026-01-04", active: true },
  ],
};
const charge = (id: string, extra: Partial<ChargeRecord>): ChargeRecord => ({
  id, subscriber_id: "ann", service_id: "chat", period_start: "2026-02", period_end: "2026-02", months: 1,
  monthly_cost: 20, currency: "USD", exchange_rate: 7, total_cny: 140, paid: false, ...extra,
});
const ids = (charges: ChargeRecord[]) => charges.map((c) => c.id).join(" ");

describe("a charge's day", () => {
  it("is the one stored, else its subscription's in that month, else the month", () => {
    expect(chargeDate(charge("a", { billing_date: "2026-02-09" }), book.subscriptions)).toBe("2026-02-09");
    expect(chargeDate(charge("b", {}), book.subscriptions)).toBe("2026-02-28");
    expect(chargeDate(charge("c", { service_id: "video" }), book.subscriptions)).toBe("2026-02");
  });
});

describe("the charge list", () => {
  // Three of one month, on the 28th, the 4th and the 16th: only the first two work theirs out.
  const charges = [
    charge("feb28", {}),
    charge("feb04", { subscriber_id: "bea", service_id: "video", total_cny: 53 }),
    charge("feb16", { billing_date: "2026-02-16", total_cny: 9.5, note: "Top-up" }),
    charge("jan31", { period_start: "2026-01", paid: true }),
  ];

  it("sorts by the billing date it shows, not only by its month", () => {
    expect(ids(sortCharges(charges, "month", "asc", book))).toBe("jan31 feb04 feb16 feb28");
    expect(ids(sortCharges(charges, "month", "desc", book))).toBe("feb28 feb16 feb04 jan31");
  });

  it("sorts by the other columns, amounts as numbers, and leaves the list it was given alone", () => {
    expect(ids(sortCharges(charges, "total", "asc", book)).startsWith("feb16 feb04")).toBe(true);
    expect(ids(sortCharges(charges, "subscriber", "desc", book)).startsWith("feb04")).toBe(true);
    expect(ids(sortCharges(charges, "paid", "desc", book)).startsWith("jan31")).toBe(true);
    expect(ids(sortCharges(charges, null, "asc", book))).toBe(ids(charges));
    expect(ids(charges)).toBe("feb28 feb04 feb16 jan31");
  });

  it("keeps one billing run in a fixed order, whichever way it is sorted", () => {
    const run = ["c", "a", "b"].map((id) => charge(id, { created_at: "2026-02-01T00:48:00Z", subscriber_id: id === "a" ? "bea" : "ann" }));
    expect(ids(sortCharges(run, "date", "asc", book))).toBe("b c a");
    expect(ids(sortCharges([...run].reverse(), "date", "desc", book))).toBe("b c a");
  });

  it("finds by person, service, the date shown and the note", () => {
    expect(ids(findCharges(charges, " BEA ", book))).toBe("feb04");
    expect(ids(findCharges(charges, "video", book))).toBe("feb04");
    expect(ids(findCharges(charges, "2026-02-28", book))).toBe("feb28");
    expect(ids(findCharges(charges, "top-", book))).toBe("feb16");
    expect(findCharges(charges, "  ", book)).toBe(charges);
    expect(findCharges(charges, "nobody", book)).toEqual([]);
  });
});

describe("a page of the list", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it("is the last one when the page asked for is gone, as when its only row is deleted", () => {
    expect(pageOf(rows(41), 3, 20)).toEqual({ rows: [41], page: 3, pages: 3, from: 41, to: 41 });
    expect(pageOf(rows(40), 3, 20)).toEqual({ rows: rows(40).slice(20), page: 2, pages: 2, from: 21, to: 40 });
    expect(pageOf(rows(20), 2, 20)).toMatchObject({ page: 1, pages: 1, from: 1, to: 20 });
    expect(pageOf([], 2, 20)).toMatchObject({ rows: [], page: 1, pages: 1 });
  });
});

describe("a key press", () => {
  const press = (over: object = {}) => ({ ctrlKey: false, metaKey: false, altKey: false, target: null, ...over }) as KeyboardEvent;
  const on = (selector: string) => ({ closest: (list: string) => (list.split(", ").includes(selector) ? {} : null) }) as unknown as EventTarget;
  const page = (dialog = false) => ({ querySelector: () => (dialog ? {} : null) }) as unknown as Document;

  it("is the page's when nothing else has the keyboard", () => {
    expect(isPageKey(press(), page())).toBe(true);
    expect(isPageKey(press({ target: on("button") }), page())).toBe(true);
  });

  it("is the browser's with Ctrl, Cmd or Alt: Ctrl+N opens a window, not a subscription", () => {
    for (const key of ["ctrlKey", "metaKey", "altKey"]) expect(isPageKey(press({ [key]: true }), page())).toBe(false);
  });

  it("belongs to the field or picker it is typed in, and to an open dialog", () => {
    for (const field of ["input", "textarea", "select", "[role=combobox]"]) expect(isPageKey(press({ target: on(field) }), page())).toBe(false);
    expect(isPageKey(press(), page(true))).toBe(false);
  });
});
