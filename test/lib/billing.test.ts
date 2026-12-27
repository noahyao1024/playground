import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFrankfurter } from "../helpers/frankfurter";
import { calls, startPostgrest, type Row, type StandIn } from "../helpers/postgrest";
import { generateChargesForMonth, getServerSupabase, monthlyRates } from "@/lib/billing";
import { financeDatabase } from "@/lib/finance-server";
import { resumed } from "@/lib/store";

vi.mock("@/lib/auth", () => ({ auth: async () => null }));

const ANN = "p-ann", BEA = "p-bea";
const SVC = "s-svc";

const ratesByMonth: Record<string, Record<string, number>> = {
  "2026-01": { SGD: 5.3, USD: 7.2 },
  "2026-02": { SGD: 5.25, USD: 7.1 },
  "2026-03": { SGD: 5.2, USD: 7.0 },
};
const ratesFor = async (month: string) => ratesByMonth[month] ?? {};

function tables(extra: { charges?: Row[]; subscriptions?: Row[]; services?: Row[] } = {}) {
  return {
    subscribers: [{ id: ANN, name: "Ann" }, { id: BEA, name: "Bea" }],
    services: [{ id: SVC, name: "Svc", monthly_cost: 10, currency: "SGD" }, ...(extra.services ?? [])],
    subscriptions: extra.subscriptions ?? [
      { id: "sub-ann", subscriber_id: ANN, service_id: SVC, start_date: "2026-01-31", active: true },
    ],
    charges: extra.charges ?? [],
  };
}

let db: StandIn;
async function start(t: ReturnType<typeof tables>) {
  db = await startPostgrest(t);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", db.url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "stand-in");
  return getServerSupabase()!;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await db?.close();
});

describe("the server's Supabase client", () => {
  it("leaves no timer behind, as one is made for every request", async () => {
    const every = vi.spyOn(globalThis, "setInterval");
    try {
      const billing = await start(tables());
      const finance = financeDatabase()!;
      // Only the first of them would set it, once its sign-in had started up.
      await Promise.all([billing.auth.getSession(), finance.auth.getSession()]);
      expect(every).not.toHaveBeenCalled();
    } finally {
      every.mockRestore();
    }
  });
});

describe("generateChargesForMonth", () => {
  it("bills nothing when a table cannot be read, and says what the database said", async () => {
    db = await startPostgrest(tables(), {
      intercept: (req) => (req.table === "services" ? { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } } : undefined),
    });
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", db.url);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "stand-in");
    await expect(generateChargesForMonth(getServerSupabase()!, "2026-02", ratesFor)).rejects.toThrow("Failed to fetch data: canceling statement due to statement timeout");
    expect(db.tables.charges).toHaveLength(0);
  });

  it("bills every month from the start to the target, each at its own rate, on the start day clamped to the month", async () => {
    const supabase = await start(tables());
    const result = await generateChargesForMonth(supabase, "2026-03", ratesFor);

    expect(result.generated).toBe(3);
    const written = db.tables.charges.map((c) => [c.period_start, c.billing_date, c.exchange_rate, c.total_cny]);
    expect(written).toEqual([
      ["2026-01", "2026-01-31", 5.3, 53],
      ["2026-02", "2026-02-28", 5.25, 52.5],
      ["2026-03", "2026-03-31", 5.2, 52],
    ]);
    expect(db.tables.charges.every((c) => c.origin === "auto" && c.paid === false)).toBe(true);
    // One insert for the whole run.
    expect(calls(db, "charges").filter((c) => c.startsWith("POST"))).toHaveLength(1);
  });

  it("does not bill a month again, even one whose charge was deleted", async () => {
    const supabase = await start(tables({
      charges: [{ id: "old", subscriber_id: ANN, service_id: SVC, period_start: "2026-02", deleted_at: "2026-02-10T00:00:00Z" }],
    }));
    const result = await generateChargesForMonth(supabase, "2026-03", ratesFor);
    expect(result.generated).toBe(2);
    expect(db.tables.charges.filter((c) => c.period_start === "2026-02")).toHaveLength(1);
  });

  it("sees charges past the first 1000 rows, so a billed month stays billed", async () => {
    // 1200 other charges sort ahead of Ann's January one by id, pushing it onto
    // the second page. Read in one request, it would be past PostgREST's cap and
    // January would be billed twice.
    const others = Array.from({ length: 1200 }, (_, i) => ({
      id: `a${String(i).padStart(5, "0")}`, subscriber_id: BEA, service_id: `svc-${i}`, period_start: "2025-12",
    }));
    const supabase = await start(tables({
      // First in, so it is last whether a read sorts by id or not at all.
      charges: [{ id: "z-ann-jan", subscriber_id: ANN, service_id: SVC, period_start: "2026-01" }, ...others],
    }));
    const result = await generateChargesForMonth(supabase, "2026-03", ratesFor);

    expect(result.generated).toBe(2);
    expect(db.tables.charges.filter((c) => c.subscriber_id === ANN).map((c) => c.period_start).sort())
      .toEqual(["2026-01", "2026-02", "2026-03"]);
    const reads = calls(db, "charges").filter((c) => c.startsWith("GET"));
    expect(reads).toEqual([
      "GET order=id.asc&offset=0&limit=1000",
      "GET order=id.asc&offset=1000&limit=1000",
    ]);
  });

  it("skips a currency it has no rate for, and reports it instead of substituting another", async () => {
    const supabase = await start(tables({
      services: [{ id: "s-eur", name: "Euro thing", monthly_cost: 10, currency: "EUR" }],
      subscriptions: [{ id: "sub-eur", subscriber_id: ANN, service_id: "s-eur", start_date: "2026-03-01", active: true }],
    }));
    const result = await generateChargesForMonth(supabase, "2026-03", ratesFor);
    expect(result.generated).toBe(0);
    expect(result.skipped).toEqual([{ subscriber: "Ann", service: "Euro thing", month: "2026-03", currency: "EUR" }]);
    expect(db.tables.charges).toHaveLength(0);
  });

  it("bills only the subscriber it is given, and never an inactive subscription", async () => {
    const supabase = await start(tables({
      subscriptions: [
        { id: "sub-ann", subscriber_id: ANN, service_id: SVC, start_date: "2026-03-01", active: true },
        { id: "sub-bea", subscriber_id: BEA, service_id: SVC, start_date: "2026-03-01", active: true },
        { id: "sub-off", subscriber_id: ANN, service_id: "s-other", start_date: "2026-03-01", active: false },
      ],
    }));
    const result = await generateChargesForMonth(supabase, "2026-03", ratesFor, ANN);
    expect(result.generated).toBe(1);
    expect(db.tables.charges.map((c) => c.subscriber_id)).toEqual([ANN]);
    expect(calls(db, "subscriptions")).toEqual([`GET active=eq.true&subscriber_id=eq.${ANN}`]);
  });
});

describe("a subscription paused and activated again", () => {
  it.each(["2026-01-15", "2026-01-31", null])("is not billed for the months it was paused (start date %s)", async (start_date) => {
    const supabase = await start(tables({
      subscriptions: [{ id: "sub-ann", subscriber_id: ANN, service_id: SVC, start_date, created_at: "2026-01-20T02:00:00Z", active: true }],
    }));
    const [sub] = db.tables.subscriptions;
    const bill = (month: string) => generateChargesForMonth(supabase, month, async () => ({ SGD: 5 }));
    await bill("2026-03");
    sub.active = false;
    await bill("2026-06");
    Object.assign(sub, resumed(sub as unknown as Parameters<typeof resumed>[0], "2026-07"));
    await bill("2026-08");
    expect(db.tables.charges.map((c) => c.period_start)).toEqual(["2026-01", "2026-02", "2026-03", "2026-07", "2026-08"]);
  });

  it("keeps its start date when that is this month's or still to come", () => {
    expect(resumed({ start_date: "2026-07-04" }, "2026-07")).toEqual({ active: true });
    expect(resumed({ start_date: "2026-09-01" }, "2026-07")).toEqual({ active: true });
    expect(resumed({ start_date: "2025-11-30" }, "2026-02")).toEqual({ active: true, start_date: "2026-02-28" });
  });
});

describe("monthlyRates", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("asks once for each month, for the last rates published before it began", async () => {
    // What a bill on the 1st can know, and what one weeks late asks for too.
    const asked = stubFrankfurter((day) => ({ body: { date: day, rates: { CNY: 7, SGD: day === "2025-12-31" ? 1.4 : 1.25 } } }));
    const forMonth = monthlyRates();
    await forMonth("2026-01");
    await forMonth("2026-01");
    expect((await forMonth("2026-01")).SGD).toBe(5.05);
    expect((await forMonth("2026-03")).SGD).toBe(5.656);
    expect(asked).toEqual(["2025-12-31", "2026-02-28"]);
  });

  it("has no rates for a month whose rates cannot be had, where it used to make some up", async () => {
    stubFrankfurter(() => ({ status: 503, body: "" }));
    expect(await monthlyRates()("2026-01")).toEqual({});
  });
});
