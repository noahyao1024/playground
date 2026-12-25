import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFrankfurter } from "../helpers/frankfurter";
import { publishedRates, settlementRates } from "@/lib/settlement-rates";

afterEach(() => { vi.unstubAllGlobals(); });

describe("publishedRates", () => {
  it("quotes CNY for one of each currency, for the trading day the source answers with", async () => {
    const asked = stubFrankfurter(() => ({ body: { date: "2026-10-30", rates: { CNY: 6.7194, SGD: 1.2784, JPY: 157.25 } } }));
    expect(await publishedRates("2026-10-31")).toEqual({
      // JPY to six significant digits: at four decimals it would be 0.0427.
      mid: { USD: 6.7194, SGD: 5.2561, JPY: 0.0427307 },
      asOf: "2026-10-30",
    });
    await publishedRates();
    expect(asked).toEqual(["2026-10-31", "latest"]);
  });

  it("asks the source itself, never Next's cache, and gives up on it after a while", async () => {
    const inits: Array<RequestInit | undefined> = [];
    vi.stubGlobal("fetch", async (_: string, init?: RequestInit) => {
      inits.push(init);
      return Response.json({ date: "2026-10-30", rates: { CNY: 6.7, SGD: 1.3 } });
    });
    await publishedRates("2026-10-31");
    expect(inits[0]).toMatchObject({ cache: "no-store", signal: expect.any(AbortSignal) });
    expect(inits[0]).not.toHaveProperty("next");
  });

  it("leaves out a currency the source does not give, and keeps the others", async () => {
    stubFrankfurter(() => ({ body: { date: "2026-10-30", rates: { CNY: 7, SGD: 1.4 } } }));
    expect(await publishedRates("2026-10-30")).toEqual({ mid: { USD: 7, SGD: 5 }, asOf: "2026-10-30" });
  });

  it.each([
    ["is down", () => ({ status: 503, body: "" })],
    ["cannot be reached", () => { throw new TypeError("fetch failed"); }],
    ["answers with a page", () => ({ body: "<!doctype html><title>Sign in</title>" })],
    ["gives no CNY rate", () => ({ body: { date: "2026-10-30", rates: { SGD: 1.4 } } })],
  ])("has none when the source %s", async (_, answer) => {
    stubFrankfurter(answer);
    expect(await publishedRates("2026-10-30")).toBeNull();
  });
});

describe("settlementRates", () => {
  it("puts the markup on, and rounds as a charge records it", () => {
    expect(settlementRates({ USD: 6.7194, SGD: 5.2561, JPY: 0.0427307 })).toEqual({ USD: 6.7866, SGD: 5.3087, JPY: 0.043158 });
  });
});
