"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { todayInSG } from "@/lib/dates";
import {
  CATEGORIES, FIRST_INTEREST_PLACES, ILLIQUID_CATEGORIES, LOAN_DAY_COUNTS, LOAN_DAY_COUNT_LABELS, LOAN_METHODS, LOAN_METHOD_LABELS,
  PREPAYMENT_MODES, PREPAYMENT_MODE_LABELS, REGIONS, REGION_LABELS, addMonths, decimalPlaces, displayName, hasLevelPayment, isCategory,
  loanSchedule, loanStatus, loanTermsOf, rsuTermsOf,
  type FinanceAccount, type Kind, type LoanDayCount, type LoanMethod, type LoanPeriod, type LoanPrepayment, type LoanRateChange, type LoanTerms,
  type PrepaymentMode, type Region,
} from "@/lib/finance";
import { dayLabel, original } from "@/lib/finance-format";
import { FINANCE_CURRENCIES } from "@/lib/fx";
import { LIQUID_WITHIN_MONTHS, RSU_PLANS, RSU_PLAN_LABELS, isRsuPlan, rsuLiquidity, rulesFromText, type RsuPlan, type RsuRules } from "@/lib/rsu";
import { cn } from "@/lib/utils";
import { financeAction, messageOf } from "./api";
import { LoanScheduleTable } from "./loan-schedule-table";
import { Segmented } from "./segmented";

type Form = {
  kind: Kind;
  name: string;
  institution: string;
  owner: string;
  region: Region;
  currency: string;
  category: string;
  note: string;
  /** An asset's liquid share, 0 to 1; null follows the category. */
  liquidity: number | null;
  /** Whether a debt is long-term; null follows the category. */
  longTerm: boolean | null;
  /** A loan's terms, blank (NaN, "") until filled in. */
  hasLoan: boolean;
  principal: number;
  rate: number;
  start: string;
  months: number;
  method: LoanMethod;
  /** What the bank states, where it differs from the formula; NaN or "" when not given. */
  statedPayment: number;
  firstInterest: number;
  maturity: string;
  dayCount: LoanDayCount;
  /** An asset's RSU plan, and its rules as JSON text. */
  rsuPlan: RsuPlan | "none";
  rsuRules: string;
};

const NO_LOAN = {
  loan_principal: null, loan_rate: null, loan_start: null, loan_term_months: null, loan_method: null,
  loan_payment: null, loan_first_interest: null, loan_maturity: null, loan_day_count: null,
};
const NO_RSU = { rsu_plan: null, rsu_rules: null };

/** The shape of a plan's rules, with made-up numbers: the real ones are the
 *  owner's, from the employer's own pages, and live only in the database. */
const RULES_EXAMPLE = JSON.stringify({
  currency: "USD",
  windows: { months: [3, 9], cutoff_day: 15 },
  profiles: { standard: { label: "Standard", rates: [25, 50, 75] } },
  verified_through: null,
  prices: [{ effective_date: "2026-03-01", price: 100 }],
}, null, 2);
const TERM_YEARS = [10, 15, 20, 25, 30];
const METHOD_OPTIONS = LOAN_METHODS.map((m) => ({ value: m, label: LOAN_METHOD_LABELS[m] }));
const METHOD_HINTS: Record<LoanMethod, string> = {
  annuity: "等额本息: the same payment every month, mostly interest at first.",
  equal_principal: "等额本金: the same principal every month, so the payment falls as the interest does.",
  flat: "等本等息: the same principal and the same interest every month, the interest on the whole amount borrowed. Card instalments; car and personal loans in Singapore.",
  interest_only: "先息后本: interest alone every month, and the whole principal with the last repayment.",
};
const MODE_OPTIONS = PREPAYMENT_MODES.map((m) => ({ value: m, label: PREPAYMENT_MODE_LABELS[m] }));

const KIND_OPTIONS = [
  { value: "asset", label: "Asset" },
  { value: "liability", label: "Liability" },
] as const;

/** A new account's currency follows its region until chosen by hand. */
const HOME_CURRENCY: Record<Region, string> = { CN: "CNY", SG: "SGD", OTHER: "USD" };

const blankLoan = {
  hasLoan: false, principal: Number.NaN, rate: Number.NaN, start: "", months: 360, method: "annuity" as LoanMethod,
  statedPayment: Number.NaN, firstInterest: Number.NaN, maturity: "", dayCount: "30/360" as LoanDayCount,
};

function formOf(account: FinanceAccount | null): Form {
  if (!account) {
    return {
      kind: "asset", name: "", institution: "", owner: "", region: "SG", currency: "SGD", category: "cash", note: "",
      liquidity: null, longTerm: null, ...blankLoan, rsuPlan: "none", rsuRules: "",
    };
  }
  const terms = loanTermsOf(account);
  return {
    kind: account.kind,
    name: account.name,
    institution: account.institution ?? "",
    owner: account.owner ?? "",
    region: account.region,
    currency: account.currency,
    category: account.category,
    note: account.note ?? "",
    liquidity: account.liquidity == null ? null : Number(account.liquidity),
    longTerm: account.long_term ?? null,
    ...(terms
      ? {
        hasLoan: true, principal: terms.principal, rate: terms.rate, start: terms.start, months: terms.months, method: terms.method,
        statedPayment: terms.payment ?? Number.NaN, firstInterest: terms.firstInterest ?? Number.NaN, maturity: terms.maturity ?? "",
        dayCount: terms.dayCount ?? "30/360",
      }
      : blankLoan),
    rsuPlan: isRsuPlan(account.rsu_plan) ? account.rsu_plan : "none",
    rsuRules: account.rsu_rules ? JSON.stringify(account.rsu_rules, null, 2) : "",
  };
}

/** What rules say, in a line: when the windows fall, and what they sell by. */
function describeRules(r: RsuRules): string {
  const months = r.windows.months.map((m) => new Date(Date.UTC(2000, m - 1, 1)).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }));
  const when = months.length > 1 ? `${months.slice(0, -1).join(", ")} and ${months.at(-1)}` : months[0];
  const profiles = Object.keys(r.profiles).length;
  const latest = r.prices?.at(-1);
  return `Windows in ${when}, cut off on day ${r.windows.cutoff_day} · ${profiles} ${profiles === 1 ? "profile" : "profiles"} · priced in ${r.currency}`
    + (latest ? `, ${original(latest.price, r.currency, { code: false })} since ${dayLabel(latest.effective_date)}` : "")
    + (r.verified_through ? ` · checked through ${dayLabel(r.verified_through)}` : "");
}

/** What the form's loan terms still lack, or null when they make a loan. */
function loanProblem(f: Form): string | null {
  if (!(f.principal > 0)) return "Enter the amount borrowed";
  if (!(f.rate >= 0 && f.rate < 100)) return "Enter the annual rate, in percent";
  if (!f.start) return "Enter the first repayment date";
  if (!(Number.isInteger(f.months) && f.months >= 1 && f.months <= 600)) return "Enter the term, in whole months";
  if (Number.isFinite(f.statedPayment) && !(f.statedPayment > 0)) return "The bank's monthly payment has to be above zero";
  if (Number.isFinite(f.firstInterest) && !(f.firstInterest >= 0)) return "The first repayment's interest cannot be below zero";
  if (Number.isFinite(f.firstInterest) && decimalPlaces(f.firstInterest) > FIRST_INTEREST_PLACES) {
    return `The first repayment's interest goes to ${FIRST_INTEREST_PLACES} decimal places at most`;
  }
  const last = addMonths(f.start, f.months - 1), after = addMonths(f.start, f.months);
  if (f.maturity && (f.maturity < last || f.maturity >= after)) {
    return `The contract's end date falls from the last monthly repayment, ${dayLabel(last)}, to before ${dayLabel(after)}`;
  }
  return null;
}

/** How the form's loan counts interest, as stored: by the month is the
 *  default, and 等本等息 charges by the month whatever is chosen. */
const dayCountOf = (f: Form): LoanDayCount | null => (f.dayCount === "30/360" || f.method === "flat" ? null : f.dayCount);

/** The loan the form describes: what the bank states only where given, and
 *  a stated payment only where the method has a level one. */
function termsOf(f: Form, rateChanges: LoanRateChange[], prepayments: LoanPrepayment[]): LoanTerms {
  return {
    principal: f.principal, rate: f.rate, start: f.start, months: f.months, method: f.method,
    payment: hasLevelPayment(f.method) && Number.isFinite(f.statedPayment) ? f.statedPayment : null,
    firstInterest: Number.isFinite(f.firstInterest) ? f.firstInterest : null,
    maturity: f.maturity || null,
    dayCount: dayCountOf(f),
    rateChanges,
    prepayments,
  };
}

/** Adding an account, or changing one. `account` null adds. */
export function AccountDialog({ open, account, hasBalances, owners, onClose, onSaved }: {
  open: boolean;
  account: FinanceAccount | null;
  /** Whether the account has recorded balances, which pins its currency. */
  hasBalances: boolean;
  /** Everyone already named as an owner, offered as the owner is typed. */
  owners: string[];
  onClose: () => void;
  /** Called with the account as the server saved it, to merge into the page. */
  onSaved: (account: FinanceAccount) => void;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    // Not by a click beside it, which would lose what has been filled in.
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} disablePointerDismissal>
      {/* Straight to the name -- except by touch, where focusing a field would
          throw up the keyboard over the form before it has been read. */}
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        initialFocus={(type) => (type === "touch" ? true : nameRef.current ?? true)}
      >
        {/* Keyed, so each opening starts from the account it opened on. */}
        {open && (
          <AccountForm
            key={account?.id ?? "new"}
            account={account}
            hasBalances={hasBalances}
            owners={owners}
            nameRef={nameRef}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AccountForm({ account, hasBalances, owners, nameRef, onClose, onSaved }: {
  account: FinanceAccount | null;
  hasBalances: boolean;
  owners: string[];
  nameRef: React.RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onSaved: (account: FinanceAccount) => void;
}) {
  const [form, setForm] = useState<Form>(() => formOf(account));
  const [currencyChosen, setCurrencyChosen] = useState(account !== null);
  const [saving, setSaving] = useState(false);
  // Saved as each is added or taken back, not with the rest of the form.
  const [rateChanges, setRateChanges] = useState<LoanRateChange[]>(account?.rate_changes ?? []);
  const [prepayments, setPrepayments] = useState<LoanPrepayment[]>(account?.prepayments ?? []);
  const [showPlan, setShowPlan] = useState(false);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const categories = CATEGORIES[form.kind];
  // What the switches show when nothing was chosen: the category's default.
  const liquidShare = form.liquidity ?? (ILLIQUID_CATEGORIES.has(form.category) ? 0 : 1);
  const longTerm = form.longTerm ?? form.category === "mortgage";
  const problem = form.hasLoan ? loanProblem(form) : null;
  const today = todayInSG();
  const terms = form.kind === "liability" && form.hasLoan && !problem ? termsOf(form, rateChanges, prepayments) : null;
  const preview = terms ? loanStatus(terms, today) : null;
  // What the formula alone makes of the first repayment: what an empty field means.
  const worked = terms ? loanSchedule({ ...terms, payment: null, firstInterest: null, rateChanges: [], prepayments: [] }).periods[0] : undefined;
  const schedule = terms ? loanSchedule(terms).periods : [];
  // Rate changes go onto a loan already saved: the server checks them against its terms.
  const savedLoan = account && loanTermsOf(account) ? account : null;
  const rsu = form.kind === "asset" && form.rsuPlan !== "none" ? rulesFromText(form.rsuRules) : null;
  // What the next window may buy of the shares held today: what "liquid"
  // follows for RSUs until it is set by hand. Needs the grants already saved.
  const rsuTerms = account && form.rsuPlan !== "none" && rsu && "rules" in rsu
    ? rsuTermsOf({ ...account, kind: "asset", rsu_plan: form.rsuPlan, rsu_rules: rsu.rules })
    : null;
  const windowShare = rsuTerms ? rsuLiquidity(rsuTerms, today) : null;

  function eventsSaved(saved: FinanceAccount) {
    setRateChanges(saved.rate_changes ?? []);
    setPrepayments(saved.prepayments ?? []);
    onSaved(saved);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) { toast.error("Give the account a name"); return; }
    if (form.kind === "liability" && problem) { toast.error(problem); return; }
    if (rsu && "problem" in rsu) { toast.error(rsu.problem); return; }
    setSaving(true);
    try {
      const fields: Record<string, unknown> = {
        kind: form.kind,
        name: form.name,
        institution: form.institution,
        owner: form.owner,
        region: form.region,
        currency: form.currency,
        category: form.category,
        note: form.note,
        // Each kind keeps only what applies to it: an asset that used to be a
        // debt sheds its loan terms, a debt its liquidity.
        ...(form.kind === "asset"
          ? {
            liquidity: form.liquidity, long_term: null, ...NO_LOAN,
            ...(rsu && "rules" in rsu ? { rsu_plan: form.rsuPlan, rsu_rules: rsu.rules } : NO_RSU),
          }
          : {
            liquidity: null,
            long_term: form.longTerm,
            ...NO_RSU,
            ...(form.hasLoan
              ? {
                loan_principal: form.principal, loan_rate: form.rate, loan_start: form.start, loan_term_months: form.months, loan_method: form.method,
                loan_payment: hasLevelPayment(form.method) && Number.isFinite(form.statedPayment) ? form.statedPayment : null,
                loan_day_count: dayCountOf(form),
                loan_first_interest: Number.isFinite(form.firstInterest) ? form.firstInterest : null,
                loan_maturity: form.maturity || null,
              }
              : NO_LOAN),
          }),
      };
      const saved = account
        ? await financeAction<FinanceAccount>("updateAccount", { id: account.id, updates: fields })
        : await financeAction<FinanceAccount>("createAccount", { account: fields });
      toast.success(account ? "Account updated" : `Added ${form.name.trim()}`);
      onClose();
      onSaved(saved);
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{account ? "Edit account" : "Add an account"}</DialogTitle>
        <DialogDescription>
          {form.kind === "asset"
            ? "Something that holds money: a bank account, CPF, 公积金, a brokerage, a property."
            : "Money owed: a card, a loan, a mortgage. Its balance is recorded as what is owed."}
        </DialogDescription>
      </DialogHeader>

      <Segmented
        label="Kind"
        value={form.kind}
        options={KIND_OPTIONS}
        onChange={(kind) => set({ kind, category: isCategory(kind, form.category) ? form.category : Object.keys(CATEGORIES[kind])[0] })}
        className="w-full"
      />

      <div className="grid gap-1.5">
        <Label htmlFor="account-name">Name</Label>
        <Input id="account-name" ref={nameRef} value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder={form.kind === "asset" ? "DBS Multiplier" : "Citi Rewards card"} />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="account-institution">Institution <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="account-institution" value={form.institution} maxLength={80} onChange={(e) => set({ institution: e.target.value })} placeholder="DBS, 微信" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="account-owner">Owner <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="account-owner" list="finance-owners" value={form.owner} maxLength={40} onChange={(e) => set({ owner: e.target.value })} placeholder="Daisy" />
          <datalist id="finance-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist>
        </div>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        Shown as {form.owner.trim() && <span className="font-medium text-foreground">{form.owner.trim()} </span>}
        <span className="font-medium text-foreground">{displayPreview(form)}</span>.
      </p>

      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label>Region</Label>
          <Select
            value={form.region}
            onValueChange={(v) => {
              const region = v as Region;
              set(currencyChosen ? { region } : { region, currency: HOME_CURRENCY[region] });
            }}
          >
            <SelectTrigger className="h-9 w-full"><SelectValue>{(v: string | null) => (v ? REGION_LABELS[v as Region] : "Region")}</SelectValue></SelectTrigger>
            <SelectContent>
              {REGIONS.map((r) => <SelectItem key={r} value={r}>{REGION_LABELS[r]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label>Currency</Label>
          <Select
            value={form.currency}
            disabled={hasBalances}
            onValueChange={(v) => { setCurrencyChosen(true); set({ currency: v as string }); }}
          >
            <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {FINANCE_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      {hasBalances && (
        <p className="-mt-2 text-xs text-muted-foreground">
          Its balances are recorded in {form.currency}, so the currency stays. For money moved to another currency, add a new account.
        </p>
      )}

      <div className="grid gap-1.5">
        <Label>Category</Label>
        <Select value={form.category} onValueChange={(v) => set({ category: v as string })}>
          <SelectTrigger className="h-9 w-full"><SelectValue>{(v: string | null) => (v ? categories[v] ?? v : "Category")}</SelectValue></SelectTrigger>
          <SelectContent>
            {Object.entries(categories).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {form.kind === "asset" ? (
        <>
          {form.rsuPlan !== "none" && form.liquidity == null ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
              <div>
                <Label>Liquid</Label>
                <p className="text-xs text-muted-foreground">
                  As the buyback windows allow: what a window within {LIQUID_WITHIN_MONTHS} months may buy of the shares held, and none
                  while no window is that near{windowShare != null ? ` \u2014 ${Math.round(windowShare * 1000) / 10}% today` : ""}. Worked out day by day.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => set({ liquidity: windowShare ?? 0 })}>
                Set by hand
              </Button>
            </div>
          ) : (
            <div className="grid gap-2 rounded-lg border px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="account-liquid">Liquid</Label>
                  <p className="text-xs text-muted-foreground">Could be spent or sold now. Off for CPF, 公积金, property.</p>
                </div>
                <Switch
                  id="account-liquid"
                  checked={liquidShare > 0}
                  onCheckedChange={(on) => set({ liquidity: on ? 1 : 0 })}
                />
              </div>
              {liquidShare > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs text-muted-foreground">
                    Share that is: less than 100 for shares partly under water, counting only what you would sell today.
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <NumberInput
                      aria-label="Liquid share, percent"
                      value={Math.round(liquidShare * 1000) / 10}
                      emptyValue={Number.NaN}
                      step="any"
                      inputMode="decimal"
                      className="h-8 w-20 text-right tabular-nums"
                      // Above 0 only: "0.5" passes through "0" as it is typed, and
                      // turning it off is the switch's job, not the field's.
                      onValueChange={(pct) => { if (pct > 0 && pct <= 100) set({ liquidity: pct / 100 }); }}
                    />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                </div>
              )}
              {form.rsuPlan !== "none" && (
                <button
                  type="button"
                  onClick={() => set({ liquidity: null })}
                  className="justify-self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  Follow the buyback windows instead
                </button>
              )}
            </div>
          )}

          {(form.category === "investment" || form.rsuPlan !== "none") && (
            <div className="grid gap-2 rounded-lg border px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label>RSUs</Label>
                  <p className="text-xs text-muted-foreground">Shares granted in tranches, sold in the plan&rsquo;s buyback windows.</p>
                </div>
                <Select value={form.rsuPlan} onValueChange={(v) => set({ rsuPlan: v as RsuPlan | "none" })}>
                  <SelectTrigger aria-label="RSU plan" className="h-9 w-32 shrink-0">
                    <SelectValue>{(v: string | null) => (isRsuPlan(v) ? RSU_PLAN_LABELS[v] : "None")}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {RSU_PLANS.map((p) => <SelectItem key={p} value={p}>{RSU_PLAN_LABELS[p]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {form.rsuPlan !== "none" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="account-rsu-rules">
                    Rules <span className="font-normal text-muted-foreground">&mdash; from the plan&rsquo;s own pages, as JSON</span>
                  </Label>
                  <Textarea
                    id="account-rsu-rules" rows={9} spellCheck={false} className="font-mono md:text-xs" placeholder={RULES_EXAMPLE}
                    aria-invalid={rsu !== null && "problem" in rsu && form.rsuRules.trim() !== ""}
                    value={form.rsuRules} onChange={(e) => set({ rsuRules: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground" aria-live="polite">
                    {rsu && "rules" in rsu ? describeRules(rsu.rules) : rsu?.problem}
                  </p>
                  {!account?.rsu_grants?.length && (
                    <p className="text-xs text-muted-foreground">Its grants go on the RSU card, once the account is saved.</p>
                  )}
                </div>
              ) : (account?.rsu_grants?.length ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground">Its grants stay, counted nowhere, until a plan is set again.</p>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
            <div>
              <Label htmlFor="account-long-term">Long-term debt</Label>
              <p className="text-xs text-muted-foreground">Left out when the page excludes long-term loans. A mortgage is, unless you say not.</p>
            </div>
            <Switch id="account-long-term" checked={longTerm} onCheckedChange={(on) => set({ longTerm: on })} />
          </div>

          <div className="grid gap-3 rounded-lg border px-3 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="account-loan">Repayment schedule</Label>
                <p className="text-xs text-muted-foreground">Rate and term, to work out the monthly payment and the interest to come.</p>
              </div>
              <Switch id="account-loan" checked={form.hasLoan} onCheckedChange={(on) => set({ hasLoan: on })} />
            </div>
            {form.hasLoan && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="loan-principal">Borrowed, {form.currency}</Label>
                    <NumberInput id="loan-principal" value={form.principal} emptyValue={Number.NaN} step="any" inputMode="decimal" className="h-9 text-right tabular-nums" onValueChange={(v) => set({ principal: v })} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="loan-rate">{form.method === "flat" ? "Flat rate a year, %" : "Annual rate, %"}</Label>
                    <NumberInput id="loan-rate" value={form.rate} emptyValue={Number.NaN} step="any" inputMode="decimal" className="h-9 text-right tabular-nums" onValueChange={(v) => set({ rate: v })} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="loan-start">First repayment</Label>
                    <Input id="loan-start" type="date" value={form.start} onChange={(e) => set({ start: e.target.value })} className="h-9" />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="loan-months">Term, months</Label>
                    <NumberInput id="loan-months" value={form.months} emptyValue={Number.NaN} step={1} inputMode="numeric" className="h-9 text-right tabular-nums" onValueChange={(v) => set({ months: v })} />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Years:</span>
                  {TERM_YEARS.map((y) => (
                    <button
                      key={y}
                      type="button"
                      aria-pressed={form.months === y * 12}
                      onClick={() => set({ months: y * 12 })}
                      className="rounded-md border px-2 py-0.5 text-xs tabular-nums transition-colors hover:bg-muted aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
                    >
                      {y}
                    </button>
                  ))}
                </div>
                <Segmented label="Repayment method" value={form.method} options={METHOD_OPTIONS} onChange={(method) => set({ method })} className="w-full" />
                <p className="text-xs text-muted-foreground">
                  {METHOD_HINTS[form.method]}
                  {form.method === "flat" && " The rate is a year's: a monthly fee of 0.6% is 7.2."}
                </p>
                {form.method !== "flat" && (
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <Label>Interest counted</Label>
                      <p className="text-xs text-muted-foreground">By the day, 365, for a Singapore home loan on daily rest.</p>
                    </div>
                    <Select value={form.dayCount} onValueChange={(v) => set({ dayCount: v as LoanDayCount })}>
                      <SelectTrigger className="h-9 w-40 shrink-0"><SelectValue>{(v: string | null) => LOAN_DAY_COUNT_LABELS[(v ?? "30/360") as LoanDayCount]}</SelectValue></SelectTrigger>
                      <SelectContent>
                        {LOAN_DAY_COUNTS.map((d) => <SelectItem key={d} value={d}>{LOAN_DAY_COUNT_LABELS[d]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="grid gap-1">
                  <p className="text-xs text-muted-foreground">
                    As the bank&rsquo;s repayment plan states them, where they differ from what the terms work out to &mdash; the first
                    repayment after a rate reset often does, and the last when the contract ends after the monthly day. Empty, they are
                    worked out.
                  </p>
                  <div className="grid grid-cols-2 items-end gap-3">
                    {hasLevelPayment(form.method) && (
                      <div className="grid gap-1.5">
                        <Label htmlFor="loan-payment">Monthly payment</Label>
                        <NumberInput
                          id="loan-payment" value={form.statedPayment} emptyValue={Number.NaN} step="any" inputMode="decimal"
                          placeholder={worked ? original(worked.payment, form.currency, { code: false }) : undefined}
                          className="h-9 text-right tabular-nums" onValueChange={(v) => set({ statedPayment: v })}
                        />
                      </div>
                    )}
                    <div className="grid gap-1.5">
                      <Label htmlFor="loan-first-interest">First repayment&rsquo;s interest</Label>
                      <NumberInput
                        id="loan-first-interest" value={form.firstInterest} emptyValue={Number.NaN} step="any" inputMode="decimal"
                        placeholder={worked ? original(worked.interest, form.currency, { code: false }) : undefined}
                        className="h-9 text-right tabular-nums" onValueChange={(v) => set({ firstInterest: v })}
                      />
                    </div>
                  </div>
                  <div className="mt-2 grid gap-1.5">
                    <Label htmlFor="loan-maturity">
                      Contract end date
                      {form.start && Number.isInteger(form.months) && form.months >= 1 && (
                        <span className="font-normal text-muted-foreground">
                          (if after {dayLabel(addMonths(form.start, form.months - 1))})
                        </span>
                      )}
                    </Label>
                    <Input id="loan-maturity" type="date" value={form.maturity} onChange={(e) => set({ maturity: e.target.value })} className="h-9" />
                  </div>
                </div>
                {preview && terms ? (
                  <>
                    <p className="rounded-md bg-muted/60 px-2.5 py-2 text-xs">
                      <span className="font-medium tabular-nums">{original(preview.payment, form.currency)}</span> a month now
                      {" · "}{preview.payments_left} payments left, the last on {dayLabel(preview.last_payment)}
                      {" · "}<span className="tabular-nums">{original(preview.total_interest, form.currency, { whole: true })}</span> interest over the loan
                    </p>
                    <RateChanges
                      account={savedLoan}
                      changes={rateChanges}
                      schedule={schedule}
                      method={form.method}
                      currency={form.currency}
                      onSaved={eventsSaved}
                    />
                    <Prepayments
                      account={savedLoan}
                      prepayments={prepayments}
                      schedule={schedule}
                      method={form.method}
                      currency={form.currency}
                      onSaved={eventsSaved}
                    />
                    <button
                      type="button"
                      aria-expanded={showPlan}
                      onClick={() => setShowPlan((v) => !v)}
                      className="-ml-1 flex items-center gap-1 justify-self-start rounded px-1 text-left text-xs font-medium hover:bg-muted"
                    >
                      <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", showPlan && "rotate-90")} />
                      Every repayment
                    </button>
                    {showPlan && <LoanScheduleTable terms={terms} currency={form.currency} today={today} />}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">{problem}.</p>
                )}
              </>
            )}
          </div>
        </>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="account-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <Input id="account-note" value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} placeholder="Joint with…, rate until…" />
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : account ? "Save" : "Add account"}</Button>
      </DialogFooter>
    </form>
  );
}

/** A loan's rate changes: each from the first repayment charged at the new
 *  rate, with the payment the bank states or else one worked out. Saved the
 *  moment each is added or taken back -- a loan not saved yet has none. */
function RateChanges({ account, changes, schedule, method, currency, onSaved }: {
  /** The loan as saved; null until it has been. */
  account: FinanceAccount | null;
  changes: LoanRateChange[];
  /** The schedule as the form has it, to read each change's payment off. */
  schedule: LoanPeriod[];
  method: LoanMethod;
  currency: string;
  onSaved: (account: FinanceAccount) => void;
}) {
  const [day, setDay] = useState("");
  const [rate, setRate] = useState(Number.NaN);
  const [payment, setPayment] = useState(Number.NaN);
  const [busy, setBusy] = useState(false);
  // The change whose removal is waiting to be confirmed.
  const [removing, setRemoving] = useState<string | null>(null);

  async function add() {
    if (!account) return;
    if (!day) { toast.error("Enter the first repayment charged at the new rate"); return; }
    if (!(rate >= 0 && rate < 100)) { toast.error("Enter the new annual rate, in percent"); return; }
    setBusy(true);
    try {
      onSaved(await financeAction<FinanceAccount>("addLoanRateChange", {
        account_id: account.id,
        effective_date: day,
        rate,
        payment: hasLevelPayment(method) && Number.isFinite(payment) ? payment : null,
      }));
      setDay("");
      setRate(Number.NaN);
      setPayment(Number.NaN);
      toast.success(`${rate}% from ${dayLabel(day)}`);
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(change: LoanRateChange) {
    try {
      onSaved(await financeAction<FinanceAccount>("deleteLoanRateChange", { id: change.id }));
      toast.success(`Took back ${change.rate}% from ${dayLabel(change.effective_date)}`);
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setRemoving(null);
    }
  }

  // Enter in these fields adds the change; it must not save and close the account form around them.
  const addOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void add();
    }
  };

  return (
    <div className="grid gap-2 border-t pt-3">
      <div>
        <p className="text-sm font-medium">Rate changes</p>
        <p className="text-xs text-muted-foreground">
          From the first repayment charged at the new rate; the months before keep theirs. Saved as soon as added.
        </p>
      </div>
      {changes.length > 0 && (
        <ul className="divide-y divide-border/60 text-sm">
          {changes.map((c) => {
            const first = schedule.find((p) => p.date >= c.effective_date);
            return (
              <li key={c.id} className="flex items-center gap-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="tabular-nums">{Number(c.rate)}% from {dayLabel(c.effective_date)}</p>
                  {first && (
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {original(first.payment, currency)} a month{c.payment == null && hasLevelPayment(method) ? ", worked out" : ""}
                    </p>
                  )}
                </div>
                {removing === c.id ? (
                  <>
                    <Button type="button" variant="outline" size="sm" onClick={() => setRemoving(null)}>Keep</Button>
                    <Button type="button" variant="destructive" size="sm" onClick={() => remove(c)}>Remove</Button>
                  </>
                ) : (
                  <Button
                    type="button" variant="ghost" size="sm" aria-label={`Remove ${c.rate}% from ${dayLabel(c.effective_date)}`}
                    onClick={() => setRemoving(c.id)} className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {account ? (
        <div className="grid grid-cols-2 items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="change-day" className="text-xs">First at the new rate</Label>
            <Input id="change-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} onKeyDown={addOnEnter} className="h-9" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="change-rate" className="text-xs">Rate, %</Label>
            <NumberInput
              id="change-rate" value={rate} emptyValue={Number.NaN} step="any" inputMode="decimal"
              onValueChange={setRate} onKeyDown={addOnEnter} className="h-9 text-right tabular-nums"
            />
          </div>
          {hasLevelPayment(method) && (
            <div className="grid gap-1.5">
              <Label htmlFor="change-payment" className="text-xs">Payment <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <NumberInput
                id="change-payment" value={payment} emptyValue={Number.NaN} step="any" inputMode="decimal" placeholder="Worked out"
                onValueChange={setPayment} onKeyDown={addOnEnter} className="h-9 text-right tabular-nums"
              />
            </div>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={() => void add()} className="h-9 self-end">
            <Plus /> {busy ? "Adding…" : "Add"}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Save the loan first; then its rate changes go here.</p>
      )}
    </div>
  );
}

/** A loan's prepayments: principal repaid early, each coming off what is owed
 *  on its day. After one the payment stays and the loan ends sooner, or the end
 *  stays and the payment falls. Saved the moment each is added or taken back. */
function Prepayments({ account, prepayments, schedule, method, currency, onSaved }: {
  /** The loan as saved; null until it has been. */
  account: FinanceAccount | null;
  prepayments: LoanPrepayment[];
  /** The schedule as the form has it, to read what each prepayment left. */
  schedule: LoanPeriod[];
  method: LoanMethod;
  currency: string;
  onSaved: (account: FinanceAccount) => void;
}) {
  const [day, setDay] = useState("");
  const [amount, setAmount] = useState(Number.NaN);
  const [mode, setMode] = useState<PrepaymentMode>("shorten");
  const [payment, setPayment] = useState(Number.NaN);
  const [busy, setBusy] = useState(false);
  // The prepayment whose removal is waiting to be confirmed.
  const [removing, setRemoving] = useState<string | null>(null);
  const level = hasLevelPayment(method);

  async function add() {
    if (!account) return;
    if (!day) { toast.error("Enter the day it was paid"); return; }
    if (!(amount > 0)) { toast.error("Enter the principal prepaid"); return; }
    setBusy(true);
    try {
      onSaved(await financeAction<FinanceAccount>("addLoanPrepayment", {
        account_id: account.id,
        paid_on: day,
        amount,
        mode,
        payment: level && mode === "reduce" && Number.isFinite(payment) ? payment : null,
      }));
      setDay("");
      setAmount(Number.NaN);
      setPayment(Number.NaN);
      toast.success(`Prepaid ${original(amount, currency)} on ${dayLabel(day)}`);
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: LoanPrepayment) {
    try {
      onSaved(await financeAction<FinanceAccount>("deleteLoanPrepayment", { id: p.id }));
      toast.success(`Took back ${original(Number(p.amount), currency)} prepaid on ${dayLabel(p.paid_on)}`);
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setRemoving(null);
    }
  }

  // Enter in these fields adds the prepayment; it must not save and close the account form around them.
  const addOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void add();
    }
  };

  return (
    <div className="grid gap-2 border-t pt-3">
      <div>
        <p className="text-sm font-medium">Prepayments</p>
        <p className="text-xs text-muted-foreground">
          Principal repaid early, off what is owed on its day. Saved as soon as added.
        </p>
      </div>
      {prepayments.length > 0 && (
        <ul className="divide-y divide-border/60 text-sm">
          {prepayments.map((p) => {
            const after = schedule.find((r) => r.prepaid?.some((x) => x.paid_on === p.paid_on));
            return (
              <li key={p.id} className="flex items-center gap-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="tabular-nums">{original(Number(p.amount), currency)} on {dayLabel(p.paid_on)}</p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {after?.balance === 0 && after.principal === 0
                      ? "Repaid the loan"
                      : `${PREPAYMENT_MODE_LABELS[p.mode]}${after && level ? `, then ${original(after.payment, currency)} a month` : ""}`}
                  </p>
                </div>
                {removing === p.id ? (
                  <>
                    <Button type="button" variant="outline" size="sm" onClick={() => setRemoving(null)}>Keep</Button>
                    <Button type="button" variant="destructive" size="sm" onClick={() => remove(p)}>Remove</Button>
                  </>
                ) : (
                  <Button
                    type="button" variant="ghost" size="sm" aria-label={`Remove ${Number(p.amount)} prepaid on ${dayLabel(p.paid_on)}`}
                    onClick={() => setRemoving(p.id)} className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {account ? (
        <div className="grid gap-2">
          <div className="grid grid-cols-2 items-end gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="prepay-day" className="text-xs">Paid on</Label>
              <Input id="prepay-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} onKeyDown={addOnEnter} className="h-9" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="prepay-amount" className="text-xs">Principal, {currency}</Label>
              <NumberInput
                id="prepay-amount" value={amount} emptyValue={Number.NaN} step="any" inputMode="decimal"
                onValueChange={setAmount} onKeyDown={addOnEnter} className="h-9 text-right tabular-nums"
              />
            </div>
          </div>
          {method !== "interest_only" && (
            <Segmented label="After it" value={mode} options={MODE_OPTIONS} onChange={setMode} className="w-full" />
          )}
          <div className="grid grid-cols-2 items-end gap-2">
            {level && mode === "reduce" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="prepay-payment" className="text-xs">New payment <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <NumberInput
                  id="prepay-payment" value={payment} emptyValue={Number.NaN} step="any" inputMode="decimal" placeholder="Worked out"
                  onValueChange={setPayment} onKeyDown={addOnEnter} className="h-9 text-right tabular-nums"
                />
              </div>
            ) : <span />}
            <Button type="button" variant="outline" disabled={busy} onClick={() => void add()} className="h-9 self-end">
              <Plus /> {busy ? "Adding…" : "Add"}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Save the loan first; then its prepayments go here.</p>
      )}
    </div>
  );
}

/** The name the account will be shown by, as it is typed. */
function displayPreview(f: Form): string {
  return displayName({ name: f.name || "…", institution: f.institution });
}
