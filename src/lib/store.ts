import { supabase } from "./supabase";
import { fetchAllRows } from "./paginate";
import { addMonths, monthInSG } from "./dates";

// ─── Server write helper ────────────────────────────────────────────

// Rows on their way in, by what they say.
const adding = new Map<string, ReturnType<typeof send>>();

/** A row sent again before the first is answered -- a double click, Enter twice --
 *  gets the first one's answer. Neither the route nor the database tells a repeat
 *  from a second row that happens to say the same, and a top-up credited twice
 *  cannot be taken out of an append-only ledger. */
function serverWrite(action: string, table: string, payload: Record<string, unknown> = {}) {
  const body = JSON.stringify({ action, table, ...payload });
  if (action !== "insert") return send(body);
  const sent = adding.get(body) ?? send(body).finally(() => adding.delete(body));
  adding.set(body, sent);
  return sent;
}

async function send(body: string) {
  const res = await fetch("/api/data", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

// ─── Types ───────────────────────────────────────────────────────────

/** The list is the source of truth and the type is derived from it, so a
 *  currency cannot be half-added: anything appearing in one and not the other
 *  stops compiling. Order is the order the pickers show. */
export const CURRENCIES = ["SGD", "USD", "JPY"] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface Service {
  id: string;
  name: string;
  monthly_cost: number;
  currency: Currency;
}

export interface Subscriber {
  id: string;
  name: string;
  /** Whose wallet this person's charges come out of, when not their own. One
   *  level deep: nobody pays from the wallet of someone who pays from another. */
  pays_from?: string | null;
}

export interface Subscription {
  id: string;
  subscriber_id: string;
  service_id: string;
  start_date: string; // YYYY-MM-DD
  exchange_rate?: number; // legacy, now set at charge time
  active: boolean;
  note?: string | null;
  /** null detaches the card; undefined would be dropped from the request. */
  payment_method_id?: string | null;
  created_at?: string;
  /** Null until the row is edited; set by a trigger on every update. */
  updated_at?: string | null;
}

export interface ChargeRecord {
  id: string;
  subscriber_id: string;
  /** Absent on a one-off charge, which carries its own `label` instead. */
  service_id?: string | null;
  /** Name of a one-off charge; only set when there is no service_id. */
  label?: string | null;
  period_start: string;
  period_end: string;
  months: number;
  monthly_cost: number;
  currency: Currency;
  exchange_rate: number;
  total_cny: number;
  paid: boolean;
  /** Date in Singapore, stamped by the database when `paid` flips to true. */
  paid_date?: string | null;
  /** Exact moment payment was marked; the database sets it, not the client. */
  paid_at?: string | null;
  /** null detaches the card and clears the note; undefined would be dropped
   *  from the request and leave either one as it was. */
  payment_method_id?: string | null;
  note?: string | null;
  created_at?: string;
  /** Null until the row is edited; set by a trigger on every update. */
  updated_at?: string | null;
  /** Who created it: the monthly run, or a person. The note used to carry this
   *  and stopped being reliable the moment someone typed over it. */
  origin?: "auto" | "manual" | null;
  /** The day this charge is for. Null on rows written before it was stored, where
   *  the display still derives one from the subscription when it can. */
  billing_date?: string | null;
  /** Set instead of removing the row, so a delete can be taken back and any wallet
   *  entry that settled it still resolves. */
  deleted_at?: string | null;
}

export type WalletKind = "topup" | "charge" | "adjustment";

/** One line of a person's ledger. Append-only: a mistake is corrected by posting
 *  another entry, never by changing this one. */
export interface WalletEntry {
  id: string;
  subscriber_id: string;
  /** Positive credits the person, negative debits them. */
  amount_cny: number;
  kind: WalletKind;
  charge_id?: string | null;
  note?: string | null;
  created_at?: string;
}

export type CardType = "visa" | "mastercard" | "amex" | "discover" | "unionpay" | "jcb" | "diners" | "unknown";

export interface PaymentMethod {
  id: string;
  label: string;
  card_type: CardType;
  last4: string;
  is_default: boolean;
  created_at?: string;
  /** Only for the people who edit the split bill: the public key reads the
   *  columns above, and these come from /api/data (fetchCardDetails). */
  cardholder_name?: string;
  expiry_month?: number;
  expiry_year?: number;
}

/** What only editors see of a card. */
export type CardDetails = Required<Pick<PaymentMethod, "id" | "cardholder_name" | "expiry_month" | "expiry_year">>;

/** The columns of payment_methods the public key may read. */
export const PUBLIC_CARD_COLUMNS = "id, label, card_type, last4, is_default, created_at";

export function detectCardType(cardNumber: string): CardType {
  const n = cardNumber.replace(/\D/g, "");
  if (!n) return "unknown";
  if (/^4/.test(n)) return "visa";
  if (/^5[1-5]/.test(n) || /^2(2[2-9][1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)/.test(n)) return "mastercard";
  if (/^3[47]/.test(n)) return "amex";
  if (/^6(?:011|5)/.test(n)) return "discover";
  if (/^62/.test(n)) return "unionpay";
  if (/^35(?:2[89]|[3-8])/.test(n)) return "jcb";
  if (/^3(?:0[0-5]|[68])/.test(n)) return "diners";
  return "unknown";
}

/** How the form shows a saved card's number: only its last four are kept. */
export const maskedCard = (last4: string) => `**** **** **** ${last4}`;

/** The brand of the card the form holds: the one it had, while its number is
 *  still shown masked, or else what the number says. */
export function cardTypeOfForm(cardNumber: string, editing: Pick<PaymentMethod, "card_type" | "last4"> | null): CardType {
  return editing && cardNumber === maskedCard(editing.last4) ? editing.card_type : detectCardType(cardNumber);
}

/** A card as the form describes it, ready to save. Editing shows the number
 *  masked to its last four digits, which say nothing of the brand: left masked,
 *  the card keeps the brand it has. */
export function cardFromForm(
  form: { label: string; cardholderName: string; cardNumber: string; expiryMonth: number; expiryYear: number; isDefault: boolean },
  editing: Pick<PaymentMethod, "card_type" | "last4"> | null,
  labels: Record<string, string>,
): Omit<PaymentMethod, "id" | "created_at"> {
  const digits = form.cardNumber.replace(/\D/g, "");
  const card_type = cardTypeOfForm(form.cardNumber, editing);
  return {
    label: form.label.trim() || `${labels[card_type]} ****${digits.slice(-4)}`,
    cardholder_name: form.cardholderName.trim(),
    card_type,
    last4: digits.slice(-4),
    expiry_month: form.expiryMonth,
    expiry_year: form.expiryYear,
    is_default: form.isDefault,
  };
}

export function maskCardNumber(cardNumber: string): string {
  const n = cardNumber.replace(/\D/g, "");
  if (n.length < 4) return n;
  return `**** **** **** ${n.slice(-4)}`;
}

export interface SubscriptionData {
  services: Service[];
  subscribers: Subscriber[];
  subscriptions: Subscription[];
  charges: ChargeRecord[];
  wallet_entries: WalletEntry[];
  payment_methods: PaymentMethod[];
}

// ─── localStorage fallback helpers ───────────────────────────────────

const LS_KEY = "subscriptionData";

function readLocal(): SubscriptionData {
  if (typeof window === "undefined") return { services: [], subscribers: [], subscriptions: [], charges: [], payment_methods: [], wallet_entries: [] };
  try {
    const raw = localStorage.getItem(LS_KEY);
    const data = raw ? JSON.parse(raw) : {};
    return {
      services: data.services ?? [],
      subscribers: data.subscribers ?? [],
      subscriptions: data.subscriptions ?? [],
      charges: data.charges ?? [],
      payment_methods: data.payment_methods ?? [],
      wallet_entries: data.wallet_entries ?? [],
    };
  } catch {
    return { services: [], subscribers: [], subscriptions: [], charges: [], payment_methods: [], wallet_entries: [] };
  }
}

function writeLocal(data: SubscriptionData): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(LS_KEY, JSON.stringify(data));
}

function localId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ─── Fetch all ───────────────────────────────────────────────────────

/** A query's rows. A read that failed is thrown, never taken for an empty list:
 *  the page would say that nobody owes anything. */
async function rowsOf<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

export async function fetchSubscriptionData(): Promise<SubscriptionData> {
  if (!supabase) return readLocal();
  // Bound to a local so the narrowing survives into the paging callbacks below;
  // TypeScript cannot carry it across a closure on a module-level binding.
  const db = supabase;

  // charges and wallet_entries are the two that grow without bound — a row per
  // subscription per month, forever — so they are read a page at a time. The
  // rest are bounded by how many people and services actually exist.
  //
  // Both carry a unique tiebreaker after created_at: a billing run stamps its
  // whole batch with the same second, and paging on a sort with ties can drop
  // rows at a page boundary. A short read of wallet_entries would misstate a
  // balance, which is how someone ends up settling against money that is not
  // there.
  const [services, subscribers, subscriptions, charges, payment_methods, wallet_entries] = await Promise.all([
    rowsOf<Service>(db.from("services").select("*").order("name")),
    rowsOf<Subscriber>(db.from("subscribers").select("*").order("name")),
    rowsOf<Subscription>(db.from("subscriptions").select("*").order("created_at")),
    fetchAllRows<ChargeRecord>((from, to) =>
      db.from("charges").select("*").is("deleted_at", null)
        .order("created_at").order("id").range(from, to)
    ),
    rowsOf<PaymentMethod>(db.from("payment_methods").select(PUBLIC_CARD_COLUMNS).order("created_at")),
    fetchAllRows<WalletEntry>((from, to) =>
      db.from("wallet_entries").select("*")
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .range(from, to)
    ),
  ]);
  return { services, subscribers, subscriptions, charges, payment_methods, wallet_entries };
}

/** Cardholder names and expiry dates, for the people who edit the split bill.
 *  Asked of the server, which checks who is asking; without Supabase, the cards
 *  in localStorage already carry them. */
export async function fetchCardDetails(): Promise<CardDetails[]> {
  if (!supabase) {
    return readLocal().payment_methods.map((p) => ({
      id: p.id, cardholder_name: p.cardholder_name ?? "", expiry_month: p.expiry_month ?? 0, expiry_year: p.expiry_year ?? 0,
    }));
  }
  const res = await fetch("/api/data?details=payment_methods", { cache: "no-store" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return (await res.json()).payment_methods as CardDetails[];
}

// ─── Services ────────────────────────────────────────────────────────

export async function addService(service: Omit<Service, "id">) {
  if (!supabase) {
    const data = readLocal();
    const newService: Service = { id: localId(), ...service };
    data.services.push(newService);
    writeLocal(data);
    return newService;
  }
  return await serverWrite("insert", "services", { data: service }) as Service;
}

export async function updateService(id: string, updates: Partial<Service>) {
  if (!supabase) {
    const data = readLocal();
    data.services = data.services.map((s) => (s.id === id ? { ...s, ...updates } : s));
    writeLocal(data);
    return;
  }
  await serverWrite("update", "services", { id, updates });
}

export async function deleteService(id: string) {
  if (!supabase) {
    const data = readLocal();
    data.services = data.services.filter((s) => s.id !== id);
    writeLocal(data);
    return;
  }
  await serverWrite("delete", "services", { id });
}

// ─── Subscribers ─────────────────────────────────────────────────────

export async function addSubscriber(name: string) {
  if (!supabase) {
    const data = readLocal();
    const newSub: Subscriber = { id: localId(), name };
    data.subscribers.push(newSub);
    writeLocal(data);
    return newSub;
  }
  return await serverWrite("insert", "subscribers", { data: { name } }) as Subscriber;
}

export async function updateSubscriber(id: string, updates: Partial<Subscriber>): Promise<{ auto_settled?: AutoSettled }> {
  if (!supabase) {
    const data = readLocal();
    data.subscribers = data.subscribers.map((s) => (s.id === id ? { ...s, ...updates } : s));
    writeLocal(data);
    return {};
  }
  return await serverWrite("update", "subscribers", { id, updates });
}

export async function deleteSubscriber(id: string) {
  if (!supabase) {
    const data = readLocal();
    data.subscribers = data.subscribers.filter((s) => s.id !== id);
    writeLocal(data);
    return;
  }
  await serverWrite("delete", "subscribers", { id });
}

// ─── Subscriptions ───────────────────────────────────────────────────

export async function addSubscription(sub: Omit<Subscription, "id" | "created_at">) {
  if (!supabase) {
    const data = readLocal();
    const newSub: Subscription = { id: localId(), ...sub };
    data.subscriptions.push(newSub);
    writeLocal(data);
    return newSub;
  }
  return await serverWrite("insert", "subscriptions", { data: sub }) as Subscription;
}

export async function updateSubscription(id: string, updates: Partial<Subscription>) {
  if (!supabase) {
    const data = readLocal();
    data.subscriptions = data.subscriptions.map((s) => (s.id === id ? { ...s, ...updates } : s));
    writeLocal(data);
    return;
  }
  await serverWrite("update", "subscriptions", { id, updates });
}

/** What activating a paused subscription writes. Billing fills every month since the
 *  start date that has no charge, so a start date left where it was would bill the
 *  months the subscription was paused. It moves on to the month it is activated in,
 *  the same day of it, and never back. */
export function resumed(sub: Pick<Subscription, "start_date" | "created_at">, month = monthInSG()): { active: true; start_date?: string } {
  const start = sub.start_date ?? sub.created_at?.slice(0, 10);
  if (!start || start.slice(0, 7) >= month) return { active: true };
  return { active: true, start_date: addMonths(start, calcMonths(start.slice(0, 7), month) - 1) };
}

export async function deleteSubscription(id: string) {
  if (!supabase) {
    const data = readLocal();
    data.subscriptions = data.subscriptions.filter((s) => s.id !== id);
    writeLocal(data);
    return;
  }
  await serverWrite("delete", "subscriptions", { id });
}

// ─── Wallet ──────────────────────────────────────────────────────────

/** What a write paid from the wallets on the way (see auto_settle): a new charge
 *  the wallet covers, what a top-up can now pay, a person moved to a wallet with
 *  money in it. Or why it could not, the write itself standing either way. */
export type AutoSettled = { settled: number; total: number } | { error: string };

/** What a charge is for: its service's name, or the label it carries when it has none. */
export function chargeName(charge: ChargeRecord, services: Service[]): string {
  return services.find((s) => s.id === charge.service_id)?.name ?? charge.label ?? "?";
}

/** The wallet a person's charges come out of: their own, unless they pay from
 *  someone else's. */
export function walletOf(subscribers: Subscriber[], id: string): string {
  return subscribers.find((s) => s.id === id)?.pays_from ?? id;
}

/** Everyone else whose charges come out of this person's wallet. */
export function payersFrom(subscribers: Subscriber[], walletId: string): Subscriber[] {
  return subscribers.filter((s) => s.id !== walletId && s.pays_from === walletId);
}

/** The wallets a person could pay from instead of their own: anyone else's that
 *  is a wallet in its own right. None while others pay from this person's --
 *  one level deep, as the database holds it. */
export function walletChoices(subscribers: Subscriber[], id: string): Subscriber[] {
  if (payersFrom(subscribers, id).length) return [];
  return subscribers.filter((s) => s.id !== id && !s.pays_from);
}

/** A toast's tail: "2 charges, ¥106.00, paid from the wallet", or what went
 *  wrong, or nothing when nothing was due. `wallets` names where from, for a
 *  run that paid from more than one. */
export function autoSettledText(result: AutoSettled | undefined, wallets = "the wallet"): string {
  if (!result) return "";
  if ("error" in result) return `Paying from ${wallets} failed: ${result.error}`;
  if (!result.settled) return "";
  return `${result.settled} charge${result.settled === 1 ? "" : "s"}, \u00a5${result.total.toFixed(2)}, paid from ${wallets}`;
}

export async function addWalletEntry(entry: Omit<WalletEntry, "id" | "created_at">): Promise<WalletEntry & { auto_settled?: AutoSettled }> {
  if (!supabase) {
    const data = readLocal();
    const created: WalletEntry = { id: localId(), ...entry };
    data.wallet_entries.push(created);
    writeLocal(data);
    return created;
  }
  return await serverWrite("insert", "wallet_entries", { data: entry }) as WalletEntry & { auto_settled?: AutoSettled };
}

/** Pay a charge out of someone's wallet — not necessarily the charge's own
 *  subscriber. Refused when the balance will not cover it. Returns the balance
 *  left. */
export async function settleCharge(chargeId: string, walletOwnerId: string, note?: string) {
  const res = await fetch("/api/settle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "settle", chargeId, walletOwnerId, note }),
  });
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body.balance as number;
}

/** Clear everything one person owes, from one wallet, in one transaction. All or
 *  nothing: a wallet that cannot cover the whole total settles none of it. */
export async function settlePerson(subscriberId: string, walletOwnerId: string, note?: string) {
  const res = await fetch("/api/settle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "settlePerson", chargeId: subscriberId, walletOwnerId, note }),
  });
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body as { settled: number; total: number; balance: number };
}

/** Undo a settlement by posting the opposite entry; the original stays. */
export async function unsettleCharge(chargeId: string, note?: string) {
  const res = await fetch("/api/settle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unsettle", chargeId, note }),
  });
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body.balance as number;
}

/** Amounts of money added up, to the cent. Added as they are, three charges of 108.9
 *  come to 326.70000000000005, and a wallet topped up with exactly 326.70 reads as
 *  short of what is owed. */
export function sumCNY(amounts: Array<number | string>): number {
  return Math.round(amounts.reduce<number>((sum, a) => sum + Number(a), 0) * 100) / 100;
}

/** Everything a person has been credited and debited, netted. Never stored. */
export function walletBalance(entries: WalletEntry[], subscriberId: string): number {
  return sumCNY(entries.filter((e) => e.subscriber_id === subscriberId).map((e) => e.amount_cny));
}

// ─── Charges ─────────────────────────────────────────────────────────

export async function addCharge(charge: Omit<ChargeRecord, "id">): Promise<ChargeRecord & { auto_settled?: AutoSettled }> {
  if (!supabase) {
    const data = readLocal();
    const newCharge: ChargeRecord = { id: localId(), ...charge };
    data.charges.push(newCharge);
    writeLocal(data);
    return newCharge;
  }
  return await serverWrite("insert", "charges", { data: charge }) as ChargeRecord & { auto_settled?: AutoSettled };
}

export async function updateCharge(id: string, updates: Partial<ChargeRecord>) {
  if (!supabase) {
    const data = readLocal();
    data.charges = data.charges.map((c) => (c.id === id ? { ...c, ...updates } : c));
    writeLocal(data);
    return;
  }
  await serverWrite("update", "charges", { id, updates });
}

/** Marks a charge deleted rather than removing it, so the action can be taken back
 *  and any wallet entry that settled it still resolves. `restoreCharge` undoes it. */
export async function deleteCharge(id: string) {
  if (!supabase) {
    const data = readLocal();
    data.charges = data.charges.filter((c) => c.id !== id);
    writeLocal(data);
    return;
  }
  await serverWrite("update", "charges", { id, updates: { deleted_at: new Date().toISOString() } });
}

export async function restoreCharge(id: string): Promise<{ auto_settled?: AutoSettled }> {
  if (!supabase) return {};
  return await serverWrite("update", "charges", { id, updates: { deleted_at: null } });
}

// ─── Payment Methods ──────────────────────────────────────────────────

export async function addPaymentMethod(pm: Omit<PaymentMethod, "id" | "created_at">) {
  if (!supabase) {
    const data = readLocal();
    if (pm.is_default) data.payment_methods = data.payment_methods.map((p) => ({ ...p, is_default: false }));
    const newPm: PaymentMethod = { id: localId(), ...pm };
    data.payment_methods.push(newPm);
    writeLocal(data);
    return newPm;
  }
  // Not caught. Clearing the old default failed silently for as long as this
  // existed, and every card made default kept the flag. If it fails now the save
  // should fail with it; the database's one-default index would refuse the
  // second default anyway, only less legibly.
  if (pm.is_default) {
    await serverWrite("update", "payment_methods", { id: "__all__", updates: { is_default: false } });
  }
  return await serverWrite("insert", "payment_methods", { data: pm }) as PaymentMethod;
}

export async function updatePaymentMethod(id: string, updates: Partial<PaymentMethod>) {
  if (!supabase) {
    const data = readLocal();
    if (updates.is_default) data.payment_methods = data.payment_methods.map((p) => ({ ...p, is_default: false }));
    data.payment_methods = data.payment_methods.map((p) => (p.id === id ? { ...p, ...updates } : p));
    writeLocal(data);
    return;
  }
  // Not caught, for the reason given in addPaymentMethod.
  if (updates.is_default) {
    await serverWrite("update", "payment_methods", { id: "__all__", updates: { is_default: false } });
  }
  await serverWrite("update", "payment_methods", { id, updates });
}

export async function deletePaymentMethod(id: string) {
  if (!supabase) {
    const data = readLocal();
    data.payment_methods = data.payment_methods.filter((p) => p.id !== id);
    writeLocal(data);
    return;
  }
  await serverWrite("delete", "payment_methods", { id });
}

// ─── Client-side billing (localStorage fallback) ─────────────────────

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

export async function billNowClient(month: string, exchangeRate: number): Promise<number> {
  const data = readLocal();
  let count = 0;
  for (const sub of data.subscriptions) {
    if (!sub.active) continue;
    const startDate = sub.start_date ?? sub.created_at?.slice(0, 10) ?? `${month}-01`;
    const startMonth = startDate.slice(0, 7);
    const service = data.services.find((s) => s.id === sub.service_id);
    if (!service) continue;
    const monthlyCost = Number(service.monthly_cost);

    for (const m of monthRange(startMonth, month)) {
      const exists = data.charges.some(
        (c) => c.subscriber_id === sub.subscriber_id && c.service_id === sub.service_id && c.period_start === m
      );
      if (exists) continue;
      const ratio = prorateRatio(startDate, m);
      if (ratio === 0) continue;
      const totalCny = monthlyCost * ratio * exchangeRate;
      const note = ratio < 1 ? `Prorated (${Math.round(ratio * 100)}%)` : "Auto-generated";
      data.charges.push({
        id: localId(),
        subscriber_id: sub.subscriber_id,
        service_id: sub.service_id,
        period_start: m,
        period_end: m,
        months: 1,
        monthly_cost: monthlyCost,
        currency: service.currency,
        exchange_rate: exchangeRate,
        total_cny: Number(totalCny.toFixed(2)),
        paid: false,
        note,
      });
      count++;
    }
  }
  writeLocal(data);
  return count;
}

// ─── Helpers ─────────────────────────────────────────────────────────

/** Days in a given month (YYYY-MM) */
export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

/**
 * Calculate the prorate ratio for a subscription in a given billing month.
 * - If start_date is before the month → 1 (full month)
 * - If start_date is within the month → (remaining days) / (total days)
 * - If start_date is after the month → 0 (don't bill)
 */
export function prorateRatio(startDate: string, billingMonth: string): number {
  const monthStart = `${billingMonth}-01`;
  const totalDays = daysInMonth(billingMonth);
  const monthEnd = `${billingMonth}-${String(totalDays).padStart(2, "0")}`;

  if (startDate <= monthStart) return 1;
  if (startDate > monthEnd) return 0;

  const startDay = parseInt(startDate.split("-")[2], 10);
  return (totalDays - startDay + 1) / totalDays;
}

export function calcMonths(start: string, end: string): number {
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em] = end.split("-").map(Number);
  return (ey - sy) * 12 + (em - sm) + 1;
}

export function calcTotalCNY(months: number, monthlyCost: number, exchangeRate: number): number {
  return months * monthlyCost * exchangeRate;
}

export function currentMonth(): string {
  return monthInSG();
}

// ─── Machine (kept as localStorage) ──────────────────────────────────

function getItem<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function setItem<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(key, JSON.stringify(value));
}

export interface Machine {
  id: string;
  hostname: string;
  ip: string;
  os: string;
  specs: string;
  location: string;
  status: "ordered" | "shipped" | "delivered" | "deployed";
  notes: string;
  createdAt: string;
  updatedAt: string;
  timeline: { status: string; date: string; note?: string }[];
}

const MACHINES_KEY = "playground_machines";

export function getMachines(): Machine[] {
  return getItem<Machine[]>(MACHINES_KEY, []);
}

export function saveMachines(machines: Machine[]): void {
  setItem(MACHINES_KEY, machines);
}

/** The machines with one that was deleted put back where it was, once. */
export function withMachineBack(machines: Machine[], machine: Machine, place: number): Machine[] {
  if (machines.some((m) => m.id === machine.id)) return machines;
  return [...machines.slice(0, place), machine, ...machines.slice(place)];
}

export function genId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
