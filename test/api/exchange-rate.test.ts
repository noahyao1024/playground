import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { stubFrankfurter } from "../helpers/frankfurter";
import { startPostgrest, type Row, type StandIn } from "../helpers/postgrest";

let db: StandIn;
let asked: string[];
/** The source as it is during a test: up unless told otherwise. */
let up: boolean;
let GET: (req: NextRequest) => Promise<Response>;

beforeEach(async () => {
  up = true;
  asked = stubFrankfurter((day) => up
    ? { body: { date: day === "latest" ? "2026-12-24" : day, rates: { CNY: 7, SGD: 1.4, JPY: 175 } } }
    : { status: 503, body: "" });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T03:00:00Z") });
  // What it remembers is kept in the module, so each test takes a new one.
  vi.resetModules();
  ({ GET } = await import("@/app/api/exchange-rate/route"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await db?.close();
});

async function rates(date?: string) {
  const res = await GET(new NextRequest(`http://localhost/api/exchange-rate${date ? `?date=${date}` : ""}`));
  return { status: res.status, body: await res.json() };
}

async function charged(charges: Row[]) {
  db = await startPostgrest({ charges });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", db.url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "stand-in");
}

describe("GET /api/exchange-rate", () => {
  it("gives today's rates with the markup on, asking the source every ten minutes at most", async () => {
    const first = await rates();
    expect(first).toEqual({ status: 200, body: {
      rates: { USD: 7.07, SGD: 5.05, JPY: 0.0404 }, mid: { USD: 7, SGD: 5, JPY: 0.04 },
      markup: 1.01, source: "live", asOf: "2026-12-24",
    } });
    vi.setSystemTime(new Date("2026-12-26T03:09:00Z"));
    expect(await rates()).toEqual(first);
    expect(asked).toEqual(["latest"]);
    vi.setSystemTime(new Date("2026-12-26T03:11:00Z"));
    await rates();
    expect(asked).toEqual(["latest", "latest"]);
  });

  it("asks once about a day gone by, and again about today, whose rate may not be out yet", async () => {
    expect((await rates("2026-10-01")).body).toMatchObject({ source: "historical", asOf: "2026-10-01", rates: { SGD: 5.05 } });
    await rates("2026-10-01");
    expect(asked).toEqual(["2026-10-01"]);
    await rates("2026-12-26");
    await rates("2026-12-26");
    expect(asked).toEqual(["2026-10-01", "2026-12-26", "2026-12-26"]);
  });

  it("answers a day still to come with the latest, and does not call it that day's", async () => {
    expect((await rates("2027-01-01")).body).toMatchObject({ source: "live", asOf: "2026-12-24" });
    expect(asked).toEqual(["latest"]);
  });

  it.each(["2026-13-01", "2026-02-30", "tomorrow"])("refuses %s, which is no day", async (date) => {
    expect((await rates(date)).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("keeps the rates it last had when the source goes down, and says they are old", async () => {
    await rates();
    up = false;
    vi.setSystemTime(new Date("2026-12-26T04:00:00Z"));
    expect((await rates()).body).toMatchObject({ source: "stale-cache", rates: { SGD: 5.05 } });
  });

  it("falls back on the rates last charged, which carry the markup already", async () => {
    up = false;
    await charged([
      { id: "old", currency: "SGD", exchange_rate: 5.3, created_at: "2026-11-01T00:00:00Z" },
      { id: "new", currency: "SGD", exchange_rate: 5.2021, created_at: "2026-12-01T00:00:00Z" },
      { id: "jpy", currency: "JPY", exchange_rate: 0.0421045, created_at: "2026-12-01T00:00:00Z" },
    ]);
    expect((await rates()).body).toMatchObject({ source: "last-recorded", rates: { SGD: 5.2021, JPY: 0.0421045 } });
  });

  it("says it has none when there is nothing to go on, rather than making one up", async () => {
    up = false;
    await charged([]);
    const { status, body } = await rates();
    expect(status).toBe(503);
    expect(body.rates).toBeUndefined();
  });
});
