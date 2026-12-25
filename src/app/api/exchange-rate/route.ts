import { NextRequest, NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/billing";
import { isRealDay } from "@/lib/dates";
import { MARKUP, publishedRates, settlementRates, type Published, type Rates } from "@/lib/settlement-rates";

const TTL = 10 * 60 * 1000;
let live: (Published & { ts: number }) | null = null;
// A day gone by keeps its rate, so it is asked about once in the process's life.
const past = new Map<string, Published>();

/** The rates of the most recent charge in each currency, for when the source is
 *  down. A better guess than a constant, which goes stale unwatched: ones written
 *  here once sat 8% above the market, and fourteen charges were billed at them.
 *
 *  A charge records what it was settled at, the markup included, so the markup
 *  comes off again: the answer puts it back on. */
async function recordedRates(): Promise<Rates> {
  const supabase = getServerSupabase();
  if (!supabase) return {};
  const { data, error } = await supabase
    .from("charges")
    .select("currency, exchange_rate, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error || !data) return {};
  const seen: Rates = {};
  for (const row of data as Array<{ currency: string; exchange_rate: number }>) {
    if (row.currency && seen[row.currency] === undefined) seen[row.currency] = Number(row.exchange_rate) / MARKUP;
  }
  return seen;
}

/** `rates` is what to settle at; `mid` is what it came from, so the markup stays
 *  visible. `source` says how far to trust it: only "live" and "historical" were
 *  published for the day asked about. */
const answer = (mid: Rates, source: "live" | "historical" | "stale-cache" | "last-recorded", asOf: string) =>
  NextResponse.json({ rates: settlementRates(mid), mid, markup: MARKUP, source, asOf });

export async function GET(req: NextRequest) {
  const date = req.nextUrl.searchParams.get("date") || null;
  if (date && !isRealDay(date)) {
    return NextResponse.json({ error: "date must be a real day, YYYY-MM-DD" }, { status: 400 });
  }

  // A day still to come has no rate of its own yet. The latest is what there is,
  // and it is answered as that.
  const today = new Date().toISOString().slice(0, 10);
  if (date && date <= today) {
    const known = past.get(date) ?? (await publishedRates(date));
    if (known) {
      // Today's own may only be published later in the day.
      if (date < today) past.set(date, known);
      return answer(known.mid, "historical", known.asOf);
    }
  } else {
    if (!live || Date.now() - live.ts >= TTL) {
      const got = await publishedRates();
      if (got) live = { ...got, ts: Date.now() };
    }
    if (live && Date.now() - live.ts < TTL) return answer(live.mid, "live", live.asOf);
  }

  if (live) return answer(live.mid, "stale-cache", live.asOf);
  const recorded = await recordedRates();
  if (Object.keys(recorded).length > 0) return answer(recorded, "last-recorded", "");
  return NextResponse.json({ error: "No exchange rate could be had" }, { status: 503 });
}
