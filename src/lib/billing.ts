import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "./paginate";
import { publishedRates, settlementRates, type Rates } from "./settlement-rates";

/** Nobody signs in to Supabase here. Left on, refreshing a session sets a timer
 *  for each client made, one a request, which then outlives it. */
export const SERVER_AUTH = { auth: { persistSession: false, autoRefreshToken: false } };

export function getServerSupabase(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, SERVER_AUTH);
}

/** What auto-settling paid: how many charges, and how much in all. */
export type AutoSettled = { settled: number; total: number };

/** Pays what these people owe -- everyone's when none are named -- out of the
 *  wallet each pays from, oldest first, every charge the balance still covers.
 *  The work is auto_settle's, in the database, where the balance check and the
 *  debit share the wallet's lock (20261001_auto_settle).
 *
 *  It follows a write that has already happened -- a bill, a charge, a top-up --
 *  and that write stands whatever happens here, so a failure comes back as a
 *  value for the caller to report rather than as a throw that would hide it. */
export async function autoSettle(db: SupabaseClient, people?: string[]): Promise<AutoSettled | { error: string }> {
  const { data, error } = await db.rpc("auto_settle", { p_people: people ?? null });
  if (error) return { error: error.message };
  const rows: Array<{ settled: number | string; total: number | string }> = Array.isArray(data) ? data : [];
  return {
    settled: rows.reduce((n, r) => n + Number(r.settled), 0),
    total: Math.round(rows.reduce((n, r) => n + Number(r.total), 0) * 100) / 100,
  };
}

/** "; 2 settled from wallets", or why none could be: the tail of a billing message. */
export function autoSettledNote(result: AutoSettled | { error: string }): string {
  if ("error" in result) return `; settling from wallets failed: ${result.error}`;
  return result.settled ? `; ${result.settled} settled from wallets` : "";
}

/** Check if a subscription should be billed for a given month.
 *  Returns true if the start date falls within or before the billing month. */
function shouldBillMonth(startDate: string, billingMonth: string): boolean {
  const startMonth = startDate.slice(0, 7);
  return startMonth <= billingMonth;
}

/** Generate list of YYYY-MM strings from startMonth to endMonth inclusive */
function monthRange(startMonth: string, endMonth: string): string[] {
  const months: string[] = [];
  const [sy, sm] = startMonth.split("-").map(Number);
  const [ey, em] = endMonth.split("-").map(Number);
  let y = sy, m = sm;
  while (y < ey || (y === ey && m <= em)) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return months;
}

/** The day before a month begins. Its rate is out by the time the month's bill is. */
const eveOf = (month: string) => new Date(Date.parse(`${month}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** What each month's foreign charges are settled at: the last rates published
 *  before it began, marked up. A bill on the 1st can know no later one, and one
 *  caught up weeks after asks for the same day, so the two agree.
 *
 *  Each month at its own: one shared rate is how February through June all went
 *  out at 5.2744 while the market moved 3.5% underneath them. Memoised, so a run
 *  asks for each month once however many subscriptions it touches.
 *
 *  Nothing stands in for a month whose rates cannot be had. The answer is empty,
 *  its charges are skipped and reported, and the next run writes them. This used
 *  to ask the site's own /api/exchange-rate and fall back on constants. Vercel
 *  Cron calls the deployment's own address, which is behind Vercel's sign-in, so
 *  that request was never answered: October to December 2026 went out at the
 *  constants, SGD up to 2.6% too high, and every run reported success. */
export function monthlyRates() {
  const seen = new Map<string, Promise<Rates>>();
  return (month: string): Promise<Rates> => {
    const rates = seen.get(month) ?? publishedRates(eveOf(month)).then((got) => (got ? settlementRates(got.mid) : {}));
    seen.set(month, rates);
    return rates;
  };
}

export async function generateChargesForMonth(
  supabase: SupabaseClient,
  month: string,
  ratesFor: (month: string) => Promise<Record<string, number>>,
  /** Restrict to one person's subscriptions. Omit to bill everyone. */
  subscriberId?: string,
): Promise<{
  generated: number;
  details: Array<{ subscriber: string; service: string; total_cny: number }>;
  skipped: Array<{ subscriber: string; service: string; month: string; currency: string }>;
}> {
  const [
    { data: subscriptions, error: subscriptionsError },
    allExistingCharges,
    { data: services, error: servicesError },
    { data: subscribers, error: subscribersError },
  ] = await Promise.all([
    subscriberId
      ? supabase.from("subscriptions").select("*").eq("active", true).eq("subscriber_id", subscriberId)
      : supabase.from("subscriptions").select("*").eq("active", true),
    // Every charge ever written, and it does have to be every one: this is the
    // only thing standing between a re-run and billing a month twice. Ordered
    // by id because paging needs a unique sort, and because a billing batch
    // shares one created_at down to the second.
    fetchAllRows<{ subscriber_id: string; service_id: string; period_start: string }>(
      (from, to) =>
        supabase
          .from("charges")
          .select("subscriber_id, service_id, period_start")
          .order("id")
          .range(from, to),
    ),
    supabase.from("services").select("*"),
    supabase.from("subscribers").select("*"),
  ]);

  const failed = subscriptionsError ?? servicesError ?? subscribersError;
  if (failed || !subscriptions || !services || !subscribers) {
    throw new Error(`Failed to fetch data${failed ? `: ${failed.message}` : ""}`);
  }

  // Build a set of "subscriber::service::month" keys for all existing charges
  const billed = new Set(
    allExistingCharges.map((c) =>
      `${c.subscriber_id}::${c.service_id}::${c.period_start}`
    )
  );

  const newCharges: Array<Record<string, unknown>> = [];
  const details: Array<{ subscriber: string; service: string; total_cny: number }> = [];
  const skipped: Array<{ subscriber: string; service: string; month: string; currency: string }> = [];

  for (const sub of subscriptions) {
    const startDate = sub.start_date ?? sub.created_at?.slice(0, 10) ?? `${month}-01`;
    const startMonth = startDate.slice(0, 7); // YYYY-MM
    const service = services.find((s: { id: string }) => s.id === sub.service_id);
    if (!service) continue;

    const monthlyCost = Number(service.monthly_cost);
    const subscriberName = subscribers.find((s: { id: string }) => s.id === sub.subscriber_id)?.name ?? "Unknown";

    // Generate charges for every month from subscription start to the target month
    for (const m of monthRange(startMonth, month)) {
      const key = `${sub.subscriber_id}::${sub.service_id}::${m}`;
      if (billed.has(key)) continue;

      if (!shouldBillMonth(startDate, m)) continue;

      const monthRates = await ratesFor(m);
      // No substituting another currency's rate. The old fallback reached for
      // USD, which is survivable when the two sit near each other and ruinous
      // when they do not: JPY trades near 0.042, so a 12,000 JPY subscription
      // billed at a USD rate lands at 81,480 CNY instead of 510. The currency
      // column is free text, so an unrecognised one is reachable by typing it.
      // Skip and report it -- a run picks up what it skipped the next time
      // round, once a rate exists, and a wrong charge would not fix itself.
      const rate = monthRates[service.currency];
      if (!rate) {
        skipped.push({ subscriber: subscriberName, service: service.name, month: m, currency: service.currency });
        continue;
      }
      const totalCny = Number((monthlyCost * rate).toFixed(2));
      const note = "Auto-generated";

      // Store the day rather than leaving it to be re-derived: the subscription it
      // would be derived from may be deleted later, and its charges outlive it.
      const [by, bm] = m.split("-").map(Number);
      const startDay = Number(startDate.slice(8, 10)) || 1;
      const lastDay = new Date(by, bm, 0).getDate();
      const billingDay = `${m}-${String(Math.min(startDay, lastDay)).padStart(2, "0")}`;

      newCharges.push({
        subscriber_id: sub.subscriber_id,
        service_id: sub.service_id,
        period_start: m,
        billing_date: billingDay,
        period_end: m,
        months: 1,
        monthly_cost: monthlyCost,
        currency: service.currency,
        exchange_rate: rate,
        total_cny: totalCny,
        paid: false,
        origin: "auto",
        note,
      });

      details.push({ subscriber: subscriberName, service: service.name, total_cny: totalCny });
    }
  }

  if (newCharges.length > 0) {
    const { error } = await supabase.from("charges").insert(newCharges);
    if (error) throw error;
  }

  return { generated: newCharges.length, details, skipped };
}
