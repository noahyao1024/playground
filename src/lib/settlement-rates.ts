/** What a charge in another currency is settled at: the mid-market rate with a
 *  markup on it.
 *
 *  ECB data by way of Frankfurter, which needs no key. One source for today and
 *  for any day before it. */
const FX = "https://api.frankfurter.dev/v1";

/** CNY for one unit of each currency. */
export type Rates = Record<string, number>;

/** Rates and the trading day they were published for: the day asked about, or the
 *  last one before it when that fell on a weekend or holiday. */
export type Published = { mid: Rates; asOf: string };

// Mid-market is a reference, not a price anyone transacts at. Settling at it means
// absorbing the offshore/onshore CNY gap, the card's FX spread and the transfer
// fee — a quiet subsidy from whoever fronts the payment. Set FX_MARKUP from a real
// statement rather than trusting this default.
export const MARKUP = Number(process.env.FX_MARKUP ?? 1.01);

/** Four decimals suits a rate near 1 and matches every rate recorded so far, so
 *  at or above 1 nothing changes. Below 1 it is not enough: JPY trades near
 *  0.042, where four decimals leaves three significant digits and puts a 12,000
 *  JPY subscription about 0.3 CNY out. Widen to six significant digits there. */
const roundRate = (n: number) => {
  if (!Number.isFinite(n) || n <= 0) return n;
  const magnitude = Math.floor(Math.log10(n));
  const decimals = magnitude >= 0 ? 4 : Math.min(5 - magnitude, 12);
  return Number(n.toFixed(decimals));
};

/** Mid-market rates with the markup on: what to settle at. */
export function settlementRates(mid: Rates): Rates {
  return Object.fromEntries(Object.entries(mid).map(([currency, rate]) => [currency, roundRate(rate * MARKUP)]));
}

/** Mid-market rates as published for `day` (YYYY-MM-DD), or the latest there are.
 *
 *  Null when they cannot be had: the source down, silent, or answering something
 *  else. What to do then is each caller's to say. The page may show an older rate
 *  and call it one; a bill may not be written at one.
 *
 *  Never through Next's cache, which hands an answer out once more after its time
 *  is up and only then asks again. The first bill of a month is the first to ask
 *  about its day in a while, so it would be the one priced at whatever that
 *  address answered weeks before. */
export async function publishedRates(day?: string): Promise<Published | null> {
  try {
    const res = await fetch(`${FX}/${day ?? "latest"}?base=USD&symbols=CNY,SGD,JPY`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { date?: string; rates?: Record<string, number> };
    const cny = Number(body.rates?.CNY);
    const sgd = Number(body.rates?.SGD);
    if (!(cny > 0) || !(sgd > 0)) return null;
    // The source quotes per USD, so CNY per SGD is the ratio of the two.
    const mid: Rates = { USD: roundRate(cny), SGD: roundRate(cny / sgd) };
    // Added only when the source returned it. A currency missing upstream should
    // cost that currency its rate, not take the other two down with it.
    const jpy = Number(body.rates?.JPY);
    if (jpy > 0) mid.JPY = roundRate(cny / jpy);
    return { mid, asOf: body.date ?? day ?? "" };
  } catch {
    return null;
  }
}
