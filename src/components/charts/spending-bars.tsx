"use client";

import { useState, type ReactNode } from "react";
import { chargeName, type ChargeRecord, type Service, type Subscriber } from "@/lib/store";

/** The services listed before the rest are folded into one line. */
const SHOWN = 10;

const yuan = (value: number) => `¥${value.toFixed(2)}`;
const sum = (charges: ChargeRecord[]) => charges.reduce((total, c) => total + Number(c.total_cny), 0);

/** What each service has cost in all, dearest first. */
export function spendingByService(charges: ChargeRecord[], services: Service[]) {
  const totals = new Map<string, number>();
  for (const c of charges) {
    const name = chargeName(c, services);
    totals.set(name, (totals.get(name) ?? 0) + Number(c.total_cny));
  }
  return [...totals].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
}

/** What each person has paid and still owes, the most first; no one with no charges. */
export function paidByPerson(charges: ChargeRecord[], subscribers: Subscriber[]) {
  return subscribers
    .map(({ id, name }) => {
      const theirs = charges.filter((c) => c.subscriber_id === id);
      return { id, name, paid: sum(theirs.filter((c) => c.paid)), unpaid: sum(theirs.filter((c) => !c.paid)) };
    })
    .filter((p) => p.paid > 0 || p.unpaid > 0)
    .sort((a, b) => b.paid + b.unpaid - (a.paid + a.unpaid));
}

/** A name and its figure over a bar, `longest` being the figure of a full one.
 *  The figure is written out, so the bar only has to compare. */
function Bar({ name, figure, parts, longest }: {
  name: string;
  figure: ReactNode;
  parts: Array<{ value: number; colour: string }>;
  longest: number;
}) {
  return (
    <li className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="truncate" title={name}>{name}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">{figure}</span>
      </div>
      <div aria-hidden className="flex h-1.5 gap-0.5">
        {parts.filter((p) => p.value > 0).map((p) => (
          <span key={p.colour} className={`min-w-0.5 rounded-full ${p.colour}`} style={{ width: `${(p.value / longest) * 100}%` }} />
        ))}
      </div>
    </li>
  );
}

export function SpendingByService({ charges, services }: { charges: ChargeRecord[]; services: Service[] }) {
  const [all, setAll] = useState(false);
  const rows = spendingByService(charges, services);
  const total = rows.reduce((t, r) => t + r.total, 0);
  const share = (value: number) => (value / total < 0.01 ? "<1%" : `${Math.round((value / total) * 100)}%`);
  // One left over is shown, not folded into a line as long as its own.
  const folds = rows.length > SHOWN + 1;
  const rest = rows.slice(SHOWN).reduce((t, r) => t + r.total, 0);
  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {(folds && !all ? rows.slice(0, SHOWN) : rows).map((r) => (
          <Bar
            key={r.name}
            name={r.name}
            figure={<><span className="text-foreground">{yuan(r.total)}</span> · {share(r.total)}</>}
            parts={[{ value: r.total, colour: "bg-(--series-1)" }]}
            longest={rows[0].total}
          />
        ))}
      </ul>
      {folds && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="text-xs tabular-nums text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
        >
          {all ? `Only the top ${SHOWN}` : `${rows.length - SHOWN} more · ${yuan(rest)} · ${share(rest)}`}
        </button>
      )}
    </div>
  );
}

const PAID = "bg-emerald-600 dark:bg-emerald-400";
const UNPAID = "bg-amber-600 dark:bg-amber-400";

export function PaidByPerson({ charges, subscribers }: { charges: ChargeRecord[]; subscribers: Subscriber[] }) {
  const rows = paidByPerson(charges, subscribers);
  return (
    <div className="space-y-3">
      <ul className="flex gap-4 text-xs text-muted-foreground">
        {[["Paid", PAID], ["Unpaid", UNPAID]].map(([label, colour]) => (
          <li key={label} className="flex items-center gap-1.5">
            <span aria-hidden className={`h-1.5 w-3 rounded-full ${colour}`} />
            {label}
          </li>
        ))}
      </ul>
      <ul className="space-y-3">
        {rows.map((p) => (
          <Bar
            key={p.id}
            name={p.name}
            figure={<><span className="text-foreground">{yuan(p.paid)}</span>{p.unpaid > 0 && ` · ${yuan(p.unpaid)} unpaid`}</>}
            parts={[{ value: p.paid, colour: PAID }, { value: p.unpaid, colour: UNPAID }]}
            longest={rows[0].paid + rows[0].unpaid}
          />
        ))}
      </ul>
    </div>
  );
}
