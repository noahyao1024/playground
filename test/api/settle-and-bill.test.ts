import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { judgeBill } from "../../scripts/daily-jobs.mjs";
import { stubFrankfurter } from "../helpers/frankfurter";
import { startPostgrest, type Row, type StandIn } from "../helpers/postgrest";

const session = vi.hoisted(() => ({ current: { user: { email: "hi@noahyao.me" } } as { user: { email: string } } | null }));
vi.mock("@/lib/auth", () => ({
  auth: async () => session.current,
  isAllowedEmail: (email: string | null | undefined) => email === "hi@noahyao.me",
}));

const { POST: settle } = await import("@/app/api/settle/route");
const { GET: cron } = await import("@/app/api/cron/bill/route");
const { POST: billNow } = await import("@/app/api/bill-now/route");

let db: StandIn;
let rpcArgs: Array<[string, Row]>;
/** What auto_settle answers next. */
let autoReply: { status: number; body: unknown };
/** Whether the source of exchange rates is up, and the days it was asked about. */
let ratesUp: boolean;
let ratesAsked: string[];
beforeEach(async () => {
  session.current = { user: { email: "hi@noahyao.me" } };
  rpcArgs = [];
  autoReply = { status: 200, body: [{ wallet: "p-ann", settled: 2, total: 106, balance_left: 4 }] };
  ratesUp = true;
  // 5 CNY to the SGD before September, 5.2 before October: 5.05 and 5.252 with the markup.
  ratesAsked = stubFrankfurter((day) => ratesUp
    ? { body: { date: day, rates: { CNY: 6.5, SGD: day < "2026-09" ? 1.3 : 1.25 } } }
    : { status: 503, body: "" });
  const record = (name: string, reply: (args: Row) => { status: number; body: unknown }) =>
    (args: Row) => { rpcArgs.push([name, args]); return reply(args); };
  db = await startPostgrest(
    {
      subscribers: [{ id: "p-ann", name: "Ann" }],
      services: [{ id: "s1", name: "Svc", monthly_cost: 10, currency: "SGD" }],
      subscriptions: [{ id: "sub1", subscriber_id: "p-ann", service_id: "s1", start_date: "2026-09-01", active: true }],
      charges: [],
    },
    {
      rpc: {
        settle_charge: record("settle_charge", (a) => a.p_charge_id === "broke"
          ? { status: 400, body: { message: "Not enough in the wallet: 5.00 available, 30.00 needed" } }
          : { status: 200, body: 70 }),
        settle_person: record("settle_person", () => ({ status: 200, body: [{ settled: 2, total: 60, balance_left: 40 }] })),
        unsettle_charge: record("unsettle_charge", () => ({ status: 200, body: 100 })),
        auto_settle: record("auto_settle", () => autoReply),
      },
      // The address Vercel Cron calls is the deployment's own, behind Vercel's sign-in.
      other: () => ({ status: 302, headers: { location: "/sso-api" } }),
    },
  );
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", db.url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "stand-in");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await db.close();
});

async function callSettle(payload: Row) {
  const res = await settle(new NextRequest("http://localhost/api/settle", { method: "POST", body: JSON.stringify(payload) }));
  return { status: res.status, body: await res.json() };
}

describe("POST /api/settle", () => {
  it("settles through the database function and returns what is left", async () => {
    const { status, body } = await callSettle({ action: "settle", chargeId: "c1", walletOwnerId: "p-ann", note: "cash" });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, balance: 70 });
    expect(rpcArgs).toEqual([["settle_charge", { p_charge_id: "c1", p_wallet_owner: "p-ann", p_note: "cash" }]]);
  });

  it("passes the function's refusal through as a 409 with its own words", async () => {
    const { status, body } = await callSettle({ action: "settle", chargeId: "broke", walletOwnerId: "p-ann" });
    expect(status).toBe(409);
    expect(body.error).toBe("Not enough in the wallet: 5.00 available, 30.00 needed");
  });

  it("settles a person and unsettles a charge", async () => {
    expect((await callSettle({ action: "settlePerson", chargeId: "p-ann", walletOwnerId: "p-ann" })).body)
      .toEqual({ ok: true, settled: 2, total: 60, balance: 40 });
    expect((await callSettle({ action: "unsettle", chargeId: "c1" })).body).toEqual({ ok: true, balance: 100 });
  });

  it("answers 400 to a body it cannot read as an object", async () => {
    for (const body of ["", "{", "null", "7"]) {
      const res = await settle(new NextRequest("http://localhost/api/settle", { method: "POST", body }));
      expect(res.status, body).toBe(400);
      expect((await res.json()).error).toBe("Expected a JSON object");
    }
  });

  it("rejects a request missing what it needs, or not signed in", async () => {
    expect((await callSettle({ action: "settle", walletOwnerId: "p-ann" })).status).toBe(400);
    expect((await callSettle({ action: "settle", chargeId: "c1" })).status).toBe(400);
    expect((await callSettle({ action: "refund", chargeId: "c1" })).status).toBe(400);
    session.current = null;
    expect((await callSettle({ action: "settle", chargeId: "c1", walletOwnerId: "p-ann" })).status).toBe(401);
    expect(rpcArgs).toHaveLength(0);
  });
});

describe("GET /api/cron/bill", () => {
  const request = (headers: Record<string, string>) => {
    const host = new URL(db.url).host;
    return new NextRequest(`${db.url}/api/cron/bill`, { headers: { host, "x-forwarded-proto": "http", ...headers } });
  };

  it("refuses to run at all until CRON_SECRET is set", async () => {
    expect((await cron(request({}))).status).toBe(500);
  });

  it("requires the secret as a bearer token", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    expect((await cron(request({ authorization: "Bearer wrong" }))).status).toBe(401);
    expect(db.tables.charges).toHaveLength(0);
  });

  it("bills the current Singapore month at that month's rate", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-30T16:30:00Z")); // 1 Oct in Singapore
    const res = await cron(request({ authorization: "Bearer s3cret" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.month).toBe("2026-10");
    expect(body.generated).toBe(2); // September and October, each once
    expect(db.tables.charges.map((c) => [c.period_start, c.exchange_rate, c.total_cny])).toEqual([
      ["2026-09", 5.05, 50.5],
      ["2026-10", 5.252, 52.52],
    ]);
    // From the source itself: the site's own address answered with a sign-in page
    // from October to December, and three bills went out at constants.
    expect(ratesAsked).toEqual(["2026-08-31", "2026-09-30"]);
    expect(db.requests.filter((r) => !r.path.startsWith("/rest/v1/"))).toEqual([]);
  });

  it("bills nothing at a rate it had to guess: says so, fails the daily run, and the next one bills it", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));
    ratesUp = false;
    const res = await cron(request({ authorization: "Bearer s3cret" }));
    const body = await res.json();
    expect(body.generated).toBe(0);
    expect(body.skipped.map((s: Row) => s.month)).toEqual(["2026-09", "2026-10"]);
    expect(db.tables.charges).toEqual([]);
    expect(judgeBill({ status: res.status, body })).toEqual({
      ok: false, text: "2026-10: 0 charge(s) generated, 2 settled from wallets, 2 skipped with no exchange rate",
    });

    ratesUp = true;
    vi.setSystemTime(new Date("2026-10-02T00:00:00Z"));
    expect((await (await cron(request({ authorization: "Bearer s3cret" }))).json()).generated).toBe(2);
    expect(db.tables.charges.map((c) => c.exchange_rate)).toEqual([5.05, 5.252]);
  });

  it("bills nothing more when it runs again the same month -- what makes the retries on the 2nd and 3rd safe", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));
    expect((await (await cron(request({ authorization: "Bearer s3cret" }))).json()).generated).toBe(2);
    for (const day of ["2026-10-02T00:00:00Z", "2026-10-03T00:00:00Z"]) {
      vi.setSystemTime(new Date(day));
      const again = await (await cron(request({ authorization: "Bearer s3cret" }))).json();
      expect(again.generated).toBe(0);
    }
    expect(db.tables.charges).toHaveLength(2);
  });

  it("then pays from the wallets what they cover, everyone's, and says how many", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));
    const body = await (await cron(request({ authorization: "Bearer s3cret" }))).json();
    expect(body.auto_settled).toEqual({ settled: 2, total: 106 });
    expect(body.message).toBe("Generated 2 charge(s); 2 settled from wallets");
    expect(rpcArgs).toEqual([["auto_settle", { p_people: null }]]);
  });

  it("still bills when paying from the wallets fails, and says that it failed", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));
    autoReply = { status: 404, body: { message: "Could not find the function public.auto_settle(p_people)" } };
    const res = await cron(request({ authorization: "Bearer s3cret" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.generated).toBe(2);
    expect(body.auto_settled).toEqual({ error: "Could not find the function public.auto_settle(p_people)" });
    expect(body.message).toMatch(/settling from wallets failed/);
  });

  it("catches up on the 2nd when the 1st never ran", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T00:00:00Z"));
    const body = await (await cron(request({ authorization: "Bearer s3cret" }))).json();
    expect(body.month).toBe("2026-10");
    expect(db.tables.charges.map((c) => c.period_start)).toEqual(["2026-09", "2026-10"]);
  });
});

describe("POST /api/bill-now", () => {
  const bill = async (payload: Row) => {
    const host = new URL(db.url).host;
    const res = await billNow(new NextRequest(`${db.url}/api/bill-now`, {
      method: "POST", body: JSON.stringify(payload), headers: { host, "x-forwarded-proto": "http" },
    }));
    return { status: res.status, body: await res.json() };
  };

  it("pays from the wallet of the person it billed, or from everyone's", async () => {
    const one = await bill({ month: "2026-10", subscriberId: "p-ann" });
    expect(one.status).toBe(200);
    expect(one.body.auto_settled).toEqual({ settled: 2, total: 106 });
    await bill({ month: "2026-10" });
    expect(rpcArgs).toEqual([["auto_settle", { p_people: ["p-ann"] }], ["auto_settle", { p_people: null }]]);
  });

  it("refuses a month that has not begun, which has no rate yet", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-31T15:00:00Z") }); // still October in Singapore
    expect(await bill({ month: "2026-11" })).toEqual({ status: 400, body: { error: "2026-11 has not begun yet" } });
    expect(db.tables.charges).toEqual([]);
    vi.setSystemTime(new Date("2026-10-31T17:00:00Z")); // and now November
    expect((await bill({ month: "2026-11" })).body.generated).toBe(3);
  });
});

describe("vercel.json", () => {
  it("runs billing on the 1st, and again on the 2nd and 3rd in case the 1st failed", () => {
    // Twice in 2026 a single missed run on the 1st left a month unbilled for
    // days. The later runs fill only what is missing, per the test above.
    const { crons } = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(crons).toContainEqual({ path: "/api/cron/bill", schedule: "0 0 1-3 * *" });
  });
});
