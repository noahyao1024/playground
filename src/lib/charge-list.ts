import { billingDate } from "./dates";
import { chargeName, type ChargeRecord, type SubscriptionData } from "./store";

/** The day a charge is for, as every list shows, finds and sorts it. Stored wins.
 *  Rows written before it was kept have it worked out from their subscription, or
 *  only the month when that is gone. */
export function chargeDate(charge: ChargeRecord, subscriptions: SubscriptionData["subscriptions"]): string {
  return charge.billing_date ?? billingDate(
    charge.period_start,
    subscriptions.find((s) => s.subscriber_id === charge.subscriber_id && s.service_id === charge.service_id)?.start_date,
  );
}

type Book = Pick<SubscriptionData, "subscribers" | "services" | "subscriptions">;

/** The charges a search finds, by person, service, day or note. */
export function findCharges(charges: ChargeRecord[], query: string, book: Book): ChargeRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return charges;
  return charges.filter((c) => [
    book.subscribers.find((s) => s.id === c.subscriber_id)?.name ?? "",
    chargeName(c, book.services),
    chargeDate(c, book.subscriptions),
    c.note ?? "",
  ].some((text) => text.toLowerCase().includes(q)));
}

/** The charges in a column's order, a copy. */
export function sortCharges(charges: ChargeRecord[], column: string | null, dir: "asc" | "desc", book: Book): ChargeRecord[] {
  const person = (c: ChargeRecord) => book.subscribers.find((s) => s.id === c.subscriber_id)?.name ?? "";
  const keys: Record<string, (c: ChargeRecord) => string | number> = {
    subscriber: person,
    service: (c) => chargeName(c, book.services),
    month: (c) => chargeDate(c, book.subscriptions),
    date: (c) => c.created_at ?? "",
    total: (c) => Number(c.total_cny),
    paid: (c) => (c.paid ? 1 : 0),
  };
  const key = column === null ? undefined : keys[column];
  if (!key) return [...charges];
  const by = new Map(charges.map((c) => [c, key(c)]));
  return [...charges].sort((a, b) => {
    const [x, y] = [by.get(a)!, by.get(b)!];
    const order = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
    if (order !== 0) return dir === "asc" ? order : -order;
    // A billing run inserts every charge in one transaction, so a whole batch shares
    // created_at down to the microsecond. Ties are broken on a fixed ascending key,
    // or the rows inside a batch would shuffle between renders.
    return b.period_start.localeCompare(a.period_start) || person(a).localeCompare(person(b)) || a.id.localeCompare(b.id);
  });
}

/** One page of a list. A page past the end is the last one: deleting the only row on
 *  it leaves one page fewer, not an empty page. */
export function pageOf<T>(rows: T[], page: number, size: number) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const shown = Math.min(Math.max(1, page), pages);
  const start = (shown - 1) * size;
  return { rows: rows.slice(start, start + size), page: shown, pages, from: start + 1, to: Math.min(start + size, rows.length) };
}

/** Whether a key press is meant for the page. One with Ctrl, Cmd or Alt is the
 *  browser's; one in a field or a picker is being typed there; and while a dialog is
 *  open the keyboard is the dialog's. */
export function isPageKey(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "target">, page: Pick<Document, "querySelector">): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if ((e.target as Element | null)?.closest?.("input, textarea, select, [role=combobox], [role=listbox]")) return false;
  return !page.querySelector("[role=dialog]");
}
