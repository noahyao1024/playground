import { isRealDay, todayInSG } from "./dates";
import type { ChargeRecord, Currency, Service } from "./store";

/** Chosen in the service picker to bill something that has no service behind it. */
export const ONE_OFF = "__one_off__";

/** The Add charge form, as filled in so far. */
export interface ChargeForm {
  subscriberId: string;
  /** A service's id, ONE_OFF, or "" while nothing is picked. */
  serviceId: string;
  date: string;
  /** A rate typed in place of the day's own; null leaves the day's in place. */
  typedRate: number | null;
  note: string;
  label: string;
  amount: number;
  currency: Currency;
}

export const emptyChargeForm = (): ChargeForm => ({
  subscriberId: "", serviceId: "", date: todayInSG(), typedRate: null, note: "", label: "", amount: 0, currency: "SGD",
});

/** The form with a change made. A typed rate was for the day and the currency it
 *  was typed beside, so it goes when either may have changed. */
export function changeForm(form: ChargeForm, change: Partial<ChargeForm>): ChargeForm {
  const repriced = "date" in change || "serviceId" in change || "currency" in change;
  return { ...form, typedRate: repriced ? null : form.typedRate, ...change };
}

/** What /api/exchange-rate answers: CNY for one unit of each currency, the markup
 *  in it, and how far to trust it. Only "live" and "historical" were published for
 *  the day asked about; the rest are the last the site knew. */
export interface RateAnswer {
  rates: Record<string, number>;
  markup: number;
  source: "live" | "historical" | "stale-cache" | "last-recorded";
  /** The day the rates were published for: the day asked about, or the trading day before it. */
  asOf: string;
}

/** Asks the site for a day's rates, or for the latest. Null when it has none. */
export async function askRates(day?: string): Promise<RateAnswer | null> {
  try {
    const res = await fetch(`/api/exchange-rate${day ? `?date=${day}` : ""}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.rates && !body.error ? (body as RateAnswer) : null;
  } catch {
    return null;
  }
}

/** The day to ask rates of, or null while the form holds none. A year typed digit
 *  by digit is 0002, 0020 and 0202 on the way to 2026, each of them a real day. */
export const rateDay = (form: Pick<ChargeForm, "date">): string | null =>
  isRealDay(form.date) && form.date >= "2000-01-01" ? form.date : null;

/** What the form comes to: worked out from what it holds now and the answer kept
 *  for its own day, never written into it. Whichever of the date, the service and
 *  the currency is filled in last, the price is that day's in that currency, and an
 *  answer that arrives late is an answer about some other day. */
export function priceOf(form: ChargeForm, services: Service[], answers: Record<string, RateAnswer | null>) {
  const service = services.find((s) => s.id === form.serviceId);
  const oneOff = form.serviceId === ONE_OFF;
  const currency = oneOff ? form.currency : service?.currency ?? null;
  const cost = oneOff ? form.amount : Number(service?.monthly_cost ?? 0);

  const day = rateDay(form);
  const answer = day === null ? null : answers[day];
  // An older rate, which the site may answer for want of a better, is not this day's.
  const published = answer && (answer.source === "live" || answer.source === "historical") ? answer : null;
  const rate = form.typedRate ?? (currency ? published?.rates[currency] ?? null : null);
  const from = form.typedRate !== null ? "typed" as const
    : rate !== null ? "published" as const
    : currency && answer === undefined ? "asking" as const
    : currency ? "none" as const : null;
  return { currency, cost, rate, from, asOf: published?.asOf ?? "", total: rate === null ? null : Number((cost * rate).toFixed(2)) };
}

/** The charge the form describes, ready to add, or why it is not one yet. */
export function chargeOf(
  form: ChargeForm, services: Service[], answers: Record<string, RateAnswer | null>,
): { charge: Omit<ChargeRecord, "id">; error?: undefined } | { charge?: undefined; error: string } {
  const oneOff = form.serviceId === ONE_OFF;
  const { currency, cost, rate, from, total } = priceOf(form, services, answers);
  if (!form.subscriberId || !currency || !isRealDay(form.date)) return { error: "Fill in all required fields" };
  if (oneOff && (!form.label.trim() || !cost)) return { error: "A one-off charge needs a name and an amount" };
  // No wallet can settle a charge of nothing, and one left unpaid stops "settle all".
  if (!cost) return { error: "That service has no monthly cost to charge" };
  if (from === "asking") return { error: "Still looking up that day's exchange rate" };
  if (rate === null || total === null) return { error: "No exchange rate could be had for that day. Type one." };
  const month = form.date.slice(0, 7);
  return {
    charge: {
      subscriber_id: form.subscriberId,
      service_id: oneOff ? null : form.serviceId,
      label: oneOff ? form.label.trim() : null,
      period_start: month, period_end: month,
      months: 1, monthly_cost: cost,
      currency, exchange_rate: rate,
      total_cny: total, paid: false, origin: "manual",
      // The picker already knows the day; period_start only keeps the month.
      billing_date: form.date,
      note: form.note || "Manual",
    },
  };
}
