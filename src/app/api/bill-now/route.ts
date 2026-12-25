import { NextRequest, NextResponse } from "next/server";
import { auth, isAllowedEmail } from "@/lib/auth";
import { monthInSG } from "@/lib/dates";
import { autoSettle, autoSettledNote, getServerSupabase, generateChargesForMonth, monthlyRates } from "@/lib/billing";

export async function POST(req: NextRequest) {
  // Check auth + whitelist
  const session = await auth();
  if (!session?.user || !isAllowedEmail(session.user.email)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = getServerSupabase();
  if (!supabase) {
    return NextResponse.json({ error: "Supabase not configured" }, { status: 500 });
  }

  // Optional month, and an optional person to restrict the run to.
  let month: string;
  let subscriberId: string | undefined;
  try {
    const body = await req.json();
    month = body.month;
    if (typeof body.subscriberId === "string" && body.subscriberId) subscriberId = body.subscriberId;
  } catch {
    month = monthInSG();
  }

  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    month = monthInSG();
  }

  // A month still to come has no rate yet, and billing it writes a charge for
  // every month between.
  if (month > monthInSG()) {
    return NextResponse.json({ error: `${month} has not begun yet` }, { status: 400 });
  }

  try {
    // No rate is taken from the request: a run can span months it never billed,
    // and each is priced at its own.
    const result = await generateChargesForMonth(supabase, month, monthlyRates(), subscriberId);
    // Then pay what the wallets cover -- this person's, or everyone's -- as
    // the monthly run does.
    const autoSettled = await autoSettle(supabase, subscriberId ? [subscriberId] : undefined);
    // A run that skipped everything would otherwise read as a clean success.
    const note = result.skipped.length
      ? ` (skipped ${result.skipped.length} with no exchange rate)`
      : "";
    return NextResponse.json({
      message: `Generated ${result.generated} charge(s)${note}${autoSettledNote(autoSettled)}`,
      month, ...result, auto_settled: autoSettled,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : typeof err === "object" && err !== null && "message" in err ? (err as { message: string }).message : JSON.stringify(err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
