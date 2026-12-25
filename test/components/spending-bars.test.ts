import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PaidByPerson, SpendingByService, paidByPerson, spendingByService } from "@/components/charts/spending-bars";
import type { ChargeRecord, Service, Subscriber } from "@/lib/store";

const charge = (extra: Partial<ChargeRecord>): ChargeRecord => ({
  id: String(Math.random()), subscriber_id: "ann", service_id: null, label: null, period_start: "2026-01-01", period_end: "2026-01-31",
  months: 1, monthly_cost: 1, currency: "CNY", exchange_rate: 1, total_cny: 1, paid: false, ...extra,
} as ChargeRecord);
const services = [{ id: "video", name: "Video" }, { id: "music", name: "Music" }] as Service[];
const people = [{ id: "ann", name: "Ann" }, { id: "bob", name: "Bob" }, { id: "cat", name: "Cat" }] as Subscriber[];
/** Each row's words, without the markup between them. */
const rows = (html: string) => [...html.matchAll(/<li class="space-y-1.5">(.*?)<\/li>/g)]
  .map(([, row]) => row.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/\s+/g, " ").trim());
const widths = (html: string) => [...html.matchAll(/style="width:([\d.]+)%"/g)].map(([, w]) => Math.round(Number(w)));

describe("spending by service", () => {
  it("adds up each service's charges, dearest first, a one-off charge under its own label", () => {
    const charges = [
      charge({ service_id: "music", total_cny: 10.1 }), charge({ service_id: "video", total_cny: 60 }),
      charge({ service_id: "music", total_cny: 10.2 }), charge({ label: "Birthday cake", total_cny: 19.7 }),
    ];
    expect(spendingByService(charges, services).map((r) => [r.name, r.total.toFixed(2)])).toEqual([
      ["Video", "60.00"], ["Music", "20.30"], ["Birthday cake", "19.70"],
    ]);
    const html = renderToStaticMarkup(createElement(SpendingByService, { charges, services }));
    expect(rows(html)).toEqual(["Video ¥60.00 · 60%", "Music ¥20.30 · 20%", "Birthday cake ¥19.70 · 20%"]);
    expect(widths(html)).toEqual([100, 34, 33]);
  });

  it("lists ten and folds the rest into one line that says what they come to", () => {
    const charges = Array.from({ length: 25 }, (_, i) => charge({ label: `Thing ${i}`, total_cny: 100 - i }));
    const html = renderToStaticMarkup(createElement(SpendingByService, { charges, services }));
    expect(rows(html)).toHaveLength(10);
    // 90 down to 76, out of 2200.
    expect(html).toContain("15 more · ¥1245.00 · 57%");
    // An eleventh takes the one line it would be folded into.
    const eleven = renderToStaticMarkup(createElement(SpendingByService, { charges: charges.slice(0, 11), services }));
    expect(rows(eleven)).toHaveLength(11);
    expect(eleven).not.toContain("<button");
  });

  it("never rounds a small share down to nothing", () => {
    const html = renderToStaticMarkup(createElement(SpendingByService, { charges: [charge({ label: "Big", total_cny: 1000 }), charge({ label: "Small", total_cny: 1 })], services }));
    expect(rows(html)[1]).toBe("Small ¥1.00 · <1%");
  });
});

describe("paid and unpaid by person", () => {
  const charges = [
    charge({ subscriber_id: "ann", total_cny: 30, paid: true }), charge({ subscriber_id: "ann", total_cny: 10 }),
    charge({ subscriber_id: "bob", total_cny: 80, paid: true }),
  ];

  it("sets each person's paid beside what they still owe, the most first, and leaves out who has no charges", () => {
    expect(paidByPerson(charges, people)).toEqual([
      { id: "bob", name: "Bob", paid: 80, unpaid: 0 },
      { id: "ann", name: "Ann", paid: 30, unpaid: 10 },
    ]);
  });

  it("draws every bar to one scale, and says in words what is unpaid", () => {
    const html = renderToStaticMarkup(createElement(PaidByPerson, { charges, subscribers: people }));
    expect(rows(html)).toEqual(["Bob ¥80.00", "Ann ¥30.00 · ¥10.00 unpaid"]);
    expect(widths(html)).toEqual([100, 38, 13]);
  });
});
