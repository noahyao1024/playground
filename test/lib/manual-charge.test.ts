import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ONE_OFF, askRates, changeForm, chargeOf, emptyChargeForm, priceOf, rateDay, type ChargeForm, type RateAnswer } from "@/lib/manual-charge";

const MARCH = "2026-03-16", TODAY = "2026-12-25";
const services = [
  { id: "chat", name: "Chat", monthly_cost: 138, currency: "SGD" as const },
  { id: "video", name: "Video", monthly_cost: 20, currency: "USD" as const },
  { id: "game", name: "Game", monthly_cost: 3000, currency: "JPY" as const },
  { id: "unpriced", name: "Unpriced", monthly_cost: 0, currency: "SGD" as const },
];
const answer = (SGD: number, USD: number, JPY: number, asOf: string, source: RateAnswer["source"] = "historical"): RateAnswer =>
  ({ rates: { SGD, USD, JPY }, markup: 1.01, source, asOf });
const answers = { [MARCH]: answer(5.45, 6.9, 0.0455, MARCH), [TODAY]: answer(5.2, 6.75, 0.0417, "2026-12-24") };

/** The form after these fields are filled in, one at a time. */
const filled = (...steps: Array<Partial<ChargeForm>>) => steps.reduce(changeForm, emptyChargeForm());
/** Every order a few things can be done in. */
const orders = <T>(steps: T[]): T[][] =>
  steps.length < 2 ? [steps] : steps.flatMap((s, i) => orders(steps.filter((_, j) => j !== i)).map((rest) => [s, ...rest]));

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T04:00:00Z`) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a charge added by hand", () => {
  it("is priced at its own day's rate, whichever of its fields is filled in last", () => {
    for (const steps of orders<Partial<ChargeForm>>([{ subscriberId: "ann" }, { date: MARCH }, { serviceId: "chat" }])) {
      expect(chargeOf(filled(...steps), services, answers).charge, JSON.stringify(steps))
        .toMatchObject({ billing_date: MARCH, period_start: "2026-03", exchange_rate: 5.45, total_cny: 752.1 });
    }
    const oneOff = { serviceId: ONE_OFF, label: "Credits", amount: 100 };
    for (const steps of orders<Partial<ChargeForm>>([{ subscriberId: "ann" }, { date: MARCH }, oneOff, { currency: "USD" }])) {
      expect(chargeOf(filled(...steps), services, answers).charge, JSON.stringify(steps))
        .toMatchObject({ billing_date: MARCH, currency: "USD", exchange_rate: 6.9, total_cny: 690 });
    }
  });

  it("is priced anew when the service is changed for one in another currency", () => {
    const form = filled({ subscriberId: "ann", serviceId: "chat", date: MARCH });
    expect(priceOf(form, services, answers)).toMatchObject({ currency: "SGD", rate: 5.45, from: "published", asOf: MARCH });
    expect(priceOf(changeForm(form, { serviceId: "video" }), services, answers)).toMatchObject({ currency: "USD", rate: 6.9 });
    expect(priceOf(changeForm(form, { serviceId: "game" }), services, answers)).toMatchObject({ currency: "JPY", rate: 0.0455, total: 136.5 });
  });

  it("keeps a rate typed in, until what it was typed for changes or it is emptied", () => {
    const form = filled({ subscriberId: "ann", serviceId: "chat", date: MARCH, typedRate: null }, { typedRate: 5.5 }, { note: "by card" });
    expect(priceOf(form, services, answers)).toMatchObject({ rate: 5.5, from: "typed", total: 759 });
    for (const change of [{ date: TODAY }, { serviceId: "chat" }, { currency: "USD" as const }]) {
      expect(priceOf(changeForm(form, change), services, answers).from, JSON.stringify(change)).toBe("published");
    }
    expect(priceOf(changeForm(form, { typedRate: null }), services, answers).rate).toBe(5.45);
  });

  it("is not added without a rate published for its day: nothing stands in for one", () => {
    const form = filled({ subscriberId: "ann", serviceId: "game", date: MARCH });
    // Pressing Add before the answer is in; no answer at all; an older rate, which the site says it is.
    expect(chargeOf(form, services, {}).error).toBe("Still looking up that day's exchange rate");
    for (const given of [null, answer(5.3, 6.8, 0.0425, "", "last-recorded"), answer(5.3, 6.8, 0.0425, "2026-12-01", "stale-cache")]) {
      expect(priceOf(form, services, { [MARCH]: given })).toMatchObject({ rate: null, total: null, from: "none" });
      expect(chargeOf(form, services, { [MARCH]: given })).toEqual({ error: "No exchange rate could be had for that day. Type one." });
    }
    // The day is known and this currency's rate is not.
    expect(chargeOf(form, services, { [MARCH]: { ...answers[MARCH], rates: { SGD: 5.45, USD: 6.9 } } }).error).toContain("Type one");
    expect(chargeOf(changeForm(form, { typedRate: 0.045 }), services, { [MARCH]: null }).charge).toMatchObject({ exchange_rate: 0.045, total_cny: 135 });
  });

  it("is written as what was filled in", () => {
    expect(chargeOf(filled({ subscriberId: "ann", serviceId: "video", date: MARCH }), services, answers).charge).toEqual({
      subscriber_id: "ann", service_id: "video", label: null, period_start: "2026-03", period_end: "2026-03", months: 1,
      monthly_cost: 20, currency: "USD", exchange_rate: 6.9, total_cny: 138, paid: false, origin: "manual", billing_date: MARCH, note: "Manual",
    });
    expect(chargeOf(filled({ subscriberId: "ann", serviceId: ONE_OFF, label: " Credits ", amount: 12.5, note: "once" }), services, answers).charge).toEqual({
      subscriber_id: "ann", service_id: null, label: "Credits", period_start: "2026-12", period_end: "2026-12", months: 1,
      monthly_cost: 12.5, currency: "SGD", exchange_rate: 5.2, total_cny: 65, paid: false, origin: "manual", billing_date: TODAY, note: "once",
    });
  });

  it("is refused while something is missing, or when it would come to nothing", () => {
    const whole = { subscriberId: "ann", serviceId: "chat", date: MARCH };
    for (const missing of [{ subscriberId: "" }, { serviceId: "" }, { date: "" }, { date: "2026-02-30" }]) {
      expect(chargeOf(filled({ ...whole, ...missing }), services, answers).error, JSON.stringify(missing)).toBe("Fill in all required fields");
    }
    for (const missing of [{ label: "  ", amount: 5 }, { label: "Credits", amount: 0 }]) {
      expect(chargeOf(filled({ ...whole, serviceId: ONE_OFF, ...missing }), services, answers).error).toBe("A one-off charge needs a name and an amount");
    }
    expect(chargeOf(filled({ ...whole, serviceId: "unpriced" }), services, answers).error).toBe("That service has no monthly cost to charge");
  });
});

describe("asking for a day's rates", () => {
  it("waits for the year to be typed: 0002, 0020 and 0202 are days too", () => {
    expect(["0002-03-16", "0020-03-16", "0202-03-16", "2026-03-16", "2026-02-30", ""].map((date) => rateDay({ date })))
      .toEqual([null, null, null, "2026-03-16", null, null]);
  });

  it("asks the site for that day, or for the latest, and has none when the site has none", async () => {
    const asked: string[] = [];
    let reply: () => Response = () => Response.json(answers[MARCH]);
    vi.stubGlobal("fetch", async (url: string) => { asked.push(url); return reply(); });
    expect(await askRates(MARCH)).toEqual(answers[MARCH]);
    await askRates();
    expect(asked).toEqual([`/api/exchange-rate?date=${MARCH}`, "/api/exchange-rate"]);
    for (const none of [
      () => Response.json({ error: "No exchange rate could be had" }, { status: 503 }),
      () => Response.json({ rates: { SGD: 5 }, error: "stale" }),
      () => new Response("<!doctype html>"),
      () => { throw new TypeError("fetch failed"); },
    ]) {
      reply = none;
      expect(await askRates(MARCH)).toBeNull();
    }
  });
});
