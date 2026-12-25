"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { todayInSG } from "@/lib/dates";
import { ONE_OFF, askRates, changeForm, chargeOf, emptyChargeForm, priceOf, rateDay, type ChargeForm, type RateAnswer } from "@/lib/manual-charge";
import { CURRENCIES, addCharge, type AutoSettled, type Currency, type Service, type Subscriber } from "@/lib/store";

/** Adds a charge by hand: one of a service's, or a one-off with a name and an amount
 *  of its own, priced at its day's rate as the monthly run prices a month. */
export function AddCharge({ services, subscribers, onAdded }: {
  services: Service[];
  subscribers: Subscriber[];
  onAdded: (autoSettled: AutoSettled | undefined) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyChargeForm);
  const [adding, setAdding] = useState(false);
  // Each day's rates as the site answered them, null where it had none.
  const [answers, setAnswers] = useState<Record<string, RateAnswer | null>>({});
  const change = (part: Partial<ChargeForm>) => setForm((f) => changeForm(f, part));

  const day = open ? rateDay(form) : null;
  const known = day !== null && day in answers;
  useEffect(() => {
    if (day === null || known) return;
    let wanted = true;
    askRates(day).then((answer) => { if (wanted) setAnswers((all) => ({ ...all, [day]: answer })); });
    return () => { wanted = false; };
  }, [day, known]);

  const price = priceOf(form, services, answers);
  const service = (id: string | null) => services.find((s) => s.id === id);
  const serviceText = (s: Service) => `${s.name} (${s.monthly_cost} ${s.currency}/mo)`;

  async function add() {
    const { charge, error } = chargeOf(form, services, answers);
    if (!charge) { toast.error(error); return; }
    setAdding(true);
    try {
      const added = await addCharge(charge);
      setForm(emptyChargeForm());
      setOpen(false);
      await onAdded(added.auto_settled);
    } catch (err: unknown) {
      toast.error(`Failed: ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    } finally {
      setAdding(false);
    }
  }

  return (
    // Asked afresh each time it opens: today's rate moves, and one that could not be had may be there now.
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (next) setAnswers({}); }}>
      <DialogTrigger render={<Button size="sm" className="h-8" />}>
        <Plus className="mr-1 h-3.5 w-3.5" /> Add charge
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Manual Charge</DialogTitle></DialogHeader>
        <div className="grid gap-4 pt-2">
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Subscriber</Label>
            <Select value={form.subscriberId} onValueChange={(val) => change({ subscriberId: val as string })}>
              <SelectTrigger className="w-full h-9"><SelectValue placeholder="Select person">{(v: string | null) => subscribers.find((s) => s.id === v)?.name ?? "Select person"}</SelectValue></SelectTrigger>
              <SelectContent>
                {subscribers.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Service</Label>
            <Select value={form.serviceId} onValueChange={(val) => change({ serviceId: val as string })}>
              <SelectTrigger className="w-full h-9">
                <SelectValue placeholder="Select service">
                  {(v: string | null) => (v === ONE_OFF ? "One-off, not a service" : service(v) ? serviceText(service(v)!) : "Select service")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ONE_OFF}>{"—"} One-off, not a service {"—"}</SelectItem>
                {services.map((s) => <SelectItem key={s.id} value={s.id}>{serviceText(s)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {form.serviceId === ONE_OFF && (
            <div className="grid gap-3 rounded-md border border-dashed px-3 py-3">
              <div className="grid gap-1.5">
                <Label className="text-xs text-muted-foreground">What for</Label>
                <Input className="h-9" value={form.label} onChange={(e) => change({ label: e.target.value })} placeholder="e.g. ChatGPT credits top-up" autoFocus />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">Amount</Label>
                  <NumberInput step="0.01" className="h-9" value={form.amount} onValueChange={(amount) => change({ amount })} placeholder="0.00" />
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">Currency</Label>
                  <Select value={form.currency} onValueChange={(val) => change({ currency: val as Currency })}>
                    <SelectTrigger className="w-full h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">Recorded on its own. No service is created, and nothing recurs.</p>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Date</Label>
            <Input type="date" className="h-9" value={form.date} onChange={(e) => change({ date: e.target.value })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Rate to CNY
                {price.from === "published" && (form.date === todayInSG()
                  ? <span className="text-emerald-700 dark:text-emerald-400">Live</span>
                  : <span className="tabular-nums">{price.asOf}</span>)}
                {price.from === "none" && <span className="text-amber-700 dark:text-amber-400">None found</span>}
              </Label>
              <NumberInput
                step="any" className="h-9" value={price.rate ?? NaN}
                placeholder={price.from === "asking" ? "Looking it up" : price.from === "none" ? "Type one" : undefined}
                // Emptied, the day's own rate comes back: a charge at no rate is a charge of nothing.
                onValueChange={(rate) => change({ typedRate: rate > 0 ? rate : null })}
              />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">Note</Label>
              <Input className="h-9" value={form.note} onChange={(e) => change({ note: e.target.value })} placeholder="Optional" />
            </div>
          </div>
          {form.subscriberId && price.cost && price.total !== null ? (
            <div className="rounded-md border bg-muted/50 px-3 py-2.5 text-sm">
              <span className="text-muted-foreground">{price.cost} {price.currency} x {price.rate} = </span>
              <span className="text-lg font-bold tabular-nums">{"¥ "}{price.total.toFixed(2)}</span>
            </div>
          ) : null}
          <Button size="sm" onClick={add} disabled={adding}>{adding ? "Adding…" : "Add charge"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
