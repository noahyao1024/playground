import { describe, expect, it } from "vitest";
import { DEFAULT_INPUTS, comparisonReady, rentOrBuy, type MarketData, type ScenarioInputs } from "@/lib/housing";
import { NEW_DRAFT, fromMarket, guidanceOf, newFrom, linkHousingProject, withAuto, withChanges, withNumber, type Draft, type MarketChoice } from "@/lib/housing-draft";
import { todayInSG } from "@/lib/dates";
import { CPF_PR_RULES, newGuidance } from "@/lib/housing-guidance";
import { EMPTY_PROPERTY, type HousingQuote } from "@/lib/housing-property";
import { housingInputs, housingMarket, housingProject } from "../helpers/housing-fixtures";

const market: MarketData = {
  ...housingMarket(),
  series: [
    ...housingMarket().series,
    { series: "hdb_resale", area: "EXAMPLE TOWN", segment: "4-room", start: "2025-Q4", values: [540_000, 550_000] },
    { series: "hdb_rent", area: "EXAMPLE TOWN", segment: "4-room", start: "2025-Q4", values: [3_000, 3_100] },
  ],
};
const data = { market, projects: [housingProject()] };
const condo: MarketChoice = { kind: "private", area: "OCR", segment: "non-landed" };
const flat: MarketChoice = { kind: "hdb", town: "EXAMPLE TOWN", flatType: "4-room" };
const size: MarketChoice = {
  kind: "project", name: "EXAMPLE CONDO", label: "Example Condo, 500 to 600 sqft", market: "OCR:non-landed", price: 1, rent: 1,
  lease: { tenure: "leasehold", lease_start: 2014, lease_term: 99 }, band: { low: 500, high: 600 }, bedrooms: 1,
};
/** The comparison with these inputs, its buyer confirmed. */
const confirmed = (i: ScenarioInputs): ScenarioInputs => ({ ...i, guidance: { ...i.guidance!, confirmed: true } });

describe("another kind of home", () => {
  it.each<[string, (i: ScenarioInputs) => ScenarioInputs]>([
    ["chosen in the form", (i) => withChanges(i, { kind: "private" })],
    ["on the market", (i) => fromMarket({ ...NEW_DRAFT, inputs: i }, data, condo).inputs],
    ["a followed development's size", (i) => fromMarket({ ...NEW_DRAFT, inputs: i }, data, size).inputs],
    ["a development linked", (i) => linkHousingProject(i, housingProject())],
  ])("%s has its own maintenance, but for a figure typed in", (_, to) => {
    expect(to(NEW_DRAFT.inputs)).toMatchObject({ kind: "private", loan_type: "bank", maintenance: 350 });
    expect(to({ ...NEW_DRAFT.inputs, maintenance: 420 }).maintenance).toBe(420);
  });

  it("goes back to a flat's with a flat, and leaves a figure given with the change", () => {
    const private_ = withChanges(NEW_DRAFT.inputs, { kind: "private" });
    expect(fromMarket({ ...NEW_DRAFT, inputs: private_ }, data, flat).inputs).toMatchObject({ kind: "hdb", maintenance: 90 });
    expect(withChanges(NEW_DRAFT.inputs, { kind: "private", maintenance: 510 }).maintenance).toBe(510);
    // Nothing about the kind of home: nothing about its maintenance.
    expect(withChanges(private_, { years: 20 })).toEqual({ ...private_, years: 20 });
  });
});

describe("a new comparison", () => {
  const { guidance } = housingInputs();
  const open: Draft = { id: "kept", name: "Kept", inputs: {
    ...housingInputs(), renovation: 45_000, annual_value: 28_000, auto: [],
    property: { ...EMPTY_PROPERTY, project: "EXAMPLE CONDO" },
    guidance: { ...guidance!, tenure: "leasehold", lease_start: 2014, lease_term: 999, cpf_limit: 300_000, annual_value_auto: false },
  } };

  it("keeps the open one's buyer, loan and costs, and leaves the home to be filled in", () => {
    const before = structuredClone(open);
    const { id, name, inputs } = newFrom(open);
    expect(open).toEqual(before);
    expect([id, name, inputs.price, inputs.rent, inputs.property]).toEqual([null, "", NaN, NaN, undefined]);
    // Another home's lease and CPF limit say nothing of this one.
    expect(inputs.guidance).toEqual({ ...guidance, tenure: "unknown", lease_start: null, lease_term: 99, cpf_limit: null, annual_value_auto: true, as_of: todayInSG() });
    expect(inputs.auto).toEqual(NEW_DRAFT.inputs.auto);
    for (const key of ["residency", "nth", "kind", "market", "loan_type", "loan_share", "loan_years", "renovation", "maintenance", "cpf_balance", "years"] as const) expect(inputs[key]).toBe(open.inputs[key]);
    // The buyer was confirmed: the price and the rent are all it waits for.
    expect(comparisonReady(inputs)).toBe(false);
    expect(comparisonReady({ ...inputs, price: 900_000, rent: 3_000 })).toBe(true);
  });

  it("goes by today's CPF rules, whichever the open one was kept under", () => {
    const old = { ...open, inputs: { ...open.inputs, guidance: { ...open.inputs.guidance!, cpf_rules: "2026-2027-v1" as const, cpf_scheme: "full" as const } } };
    expect(newFrom(old).inputs.guidance).toMatchObject({ cpf_rules: CPF_PR_RULES, cpf_scheme: "graduated" });
    const agreed = { ...open, inputs: { ...open.inputs, guidance: { ...open.inputs.guidance!, cpf_rules: CPF_PR_RULES, cpf_scheme: "full" as const } } } satisfies Draft;
    expect(newFrom(agreed).inputs.guidance).toMatchObject({ cpf_rules: CPF_PR_RULES, cpf_scheme: "full" });
    // One kept before there was any guidance gets the form's.
    expect(newFrom({ id: "old", name: "Old", inputs: DEFAULT_INPUTS }).inputs.guidance).toMatchObject({ cpf_rules: CPF_PR_RULES, as_of: todayInSG(), confirmed: false });
  });
});

describe("a home chosen on the market", () => {
  it("starts a new comparison, so that keeping it leaves the one that was open as it was", () => {
    const open: Draft = { id: "kept", name: "Kept", inputs: housingInputs() };
    const before = structuredClone(open);
    for (const choice of [condo, flat, size]) expect(fromMarket(open, data, choice)).toMatchObject({ id: null, name: "" });
    expect(open).toEqual(before);
    // The buyer, the loan and the savings are the open one's, to be confirmed again.
    const { inputs } = fromMarket(open, data, flat);
    for (const key of ["residency", "loan_years", "cpf_balance", "years"] as const) expect(inputs[key]).toBe(before.inputs[key]);
    expect(inputs.guidance).toMatchObject({ salary: 6500, age: 36, confirmed: false });
    // Looked at today, and with nothing of the open one's home.
    const elsewhere = { ...open, inputs: { ...open.inputs, guidance: { ...open.inputs.guidance!, cpf_limit: 300_000 } } };
    for (const choice of [condo, flat, size]) expect(fromMarket(elsewhere, data, choice).inputs.guidance).toMatchObject({ as_of: todayInSG(), cpf_limit: null });
    // One not kept yet is still being named.
    expect(fromMarket({ ...open, id: null, name: "Named first" }, data, flat).name).toBe("Named first");
  });

  it("leaves a private home's price and rent blank until they are typed: its market has none", () => {
    const { inputs } = fromMarket(NEW_DRAFT, data, condo);
    expect([inputs.price, inputs.rent]).toEqual([NaN, NaN]);
    expect(comparisonReady(confirmed(inputs))).toBe(false);
    const typed = fromMarket({ ...NEW_DRAFT, inputs: { ...NEW_DRAFT.inputs, price: 1_500_000 } }, data, condo).inputs;
    expect([typed.price, typed.rent]).toEqual([1_500_000, NaN]);
    expect(comparisonReady(confirmed({ ...typed, rent: 4_200 }))).toBe(true);
  });

  it("takes a flat's medians, and the market's growth; its lease is asked for", () => {
    const { inputs } = fromMarket({ ...NEW_DRAFT, inputs: { ...housingInputs(), auto: [] } }, data, flat);
    expect(inputs).toMatchObject({ kind: "hdb", price: 550_000, rent: 3_100, auto: ["growth", "rent_growth"] });
    expect(inputs.guidance).toMatchObject({ tenure: "unknown", lease_start: null, confirmed: false });
    expect(inputs.property).toEqual(EMPTY_PROPERTY);
  });

  it("takes a development's own sales and rents for the size, each with its source, and its lease", () => {
    const { inputs } = fromMarket(NEW_DRAFT, data, size);
    expect(inputs).toMatchObject({ kind: "private", market: "OCR:non-landed", price: 760_000, rent: 2_500, auto: NEW_DRAFT.inputs.auto });
    expect(inputs.guidance).toMatchObject({ tenure: "leasehold", lease_start: 2014, lease_term: 99, confirmed: false });
    expect(inputs.property).toMatchObject({ project: "EXAMPLE CONDO", area: null, area_band: { low: 500, high: 600 }, price_source: { kind: "ura_p50", amount: 760_000 }, rent_source: { kind: "ura_p50", amount: 2_500 } });
    // One no longer followed fills in what the choice carried.
    expect(fromMarket(NEW_DRAFT, { market, projects: [] }, { ...size, price: 800_000, rent: 2_600 }).inputs).toMatchObject({ price: 800_000, rent: 2_600, property: { project: null, price_source: null } });
  });
});

describe("numbers typed in", () => {
  it("counts CPF savings typed into a comparison that left CPF out", () => {
    const home = { ...NEW_DRAFT.inputs, residency: "citizen" as const, price: 600_000, rent: 3_000, guidance: { ...newGuidance("2026-10-05"), tenure: "freehold" as const } };
    expect(rentOrBuy({ ...home, cpf_balance: 100_000 }).upfront.from_cpf).toBe(0);
    for (const key of ["cpf_balance", "cpf_monthly"] as const) expect(withNumber(home, key, 100).guidance!.cpf_mode).toBe("manual");
    expect(rentOrBuy(withNumber(home, "cpf_balance", 100_000)).upfront.from_cpf).toBe(100_000);
    // A salary's estimate is not swapped for it, and nothing typed asks for nothing.
    const salaried = { ...home, guidance: { ...home.guidance, cpf_mode: "salary" as const } };
    expect(withNumber(salaried, "cpf_balance", 100_000).guidance!.cpf_mode).toBe("salary");
    expect(withNumber(home, "cpf_balance", 0).guidance!.cpf_mode).toBe("none");
  });

  it("takes an input from the market's estimate once typed, and hands it back once emptied", () => {
    const typed = withNumber(NEW_DRAFT.inputs, "growth", 4);
    expect([typed.growth, typed.auto.includes("growth"), typed.auto.length]).toEqual([4, false, NEW_DRAFT.inputs.auto.length - 1]);
    expect(withNumber(typed, "growth", NaN)).toEqual({ ...typed, auto: NEW_DRAFT.inputs.auto });
    expect(withAuto(NEW_DRAFT.inputs, "growth", false).auto).toEqual(typed.auto);
    // Any other number emptied is just blank.
    expect(withNumber(NEW_DRAFT.inputs, "renovation", NaN).renovation).toBeNaN();
  });

  it("keeps an annual value typed in from IRAS over rent × 12", () => {
    const typed = withNumber(NEW_DRAFT.inputs, "annual_value", 28_000);
    expect([typed.annual_value, typed.guidance!.annual_value_auto]).toEqual([28_000, false]);
    expect(withNumber({ ...DEFAULT_INPUTS }, "annual_value", 28_000).guidance).toBeUndefined();
  });
});

describe("changes and what goes with them", () => {
  it("asks for the buyer and the home to be confirmed again only when they are others", () => {
    const i = confirmed(NEW_DRAFT.inputs);
    for (const next of [{ residency: "citizen" }, { nth: 2 }, { kind: "private" }] as const) expect(withChanges(i, next).guidance!.confirmed).toBe(false);
    for (const next of [{ residency: i.residency }, { nth: i.nth }, { price: 5 }, { years: 20 }]) expect(withChanges(i, next).guidance!.confirmed).toBe(true);
  });

  it("gives up a quote's source once its amount is typed over, and not before", () => {
    const quote = (amount: number): HousingQuote => ({ kind: "ura_p50", amount, project: "EXAMPLE CONDO", area_sqft: null, band: null, bedrooms: null, bathrooms: null, read_at: null, url: null });
    const i = { ...housingInputs(), price: 760_000, rent: 2_500, property: { ...EMPTY_PROPERTY, project: "EXAMPLE CONDO", price_source: quote(760_000), rent_source: quote(2_500) } };
    expect(withChanges(i, { price: 770_000 }).property).toMatchObject({ price_source: null, rent_source: { amount: 2_500 } });
    expect(withChanges(i, { rent: 2_600 }).property).toMatchObject({ price_source: { amount: 760_000 }, rent_source: null });
    expect(withChanges(i, { price: 760_000, years: 10 }).property).toEqual(i.property);
  });

  it("puts a PR's salary on the rules by years as a PR, and a private home on a bank's loan", () => {
    const citizen = { ...housingInputs(), guidance: { ...housingInputs().guidance!, cpf_rules: "2026-2027-v1" as const, cpf_scheme: "full" as const } };
    expect(withChanges(citizen, { residency: "pr" }).guidance).toMatchObject({ cpf_rules: CPF_PR_RULES, cpf_scheme: "graduated" });
    expect(withChanges({ ...DEFAULT_INPUTS, loan_type: "hdb" }, { kind: "private" }).loan_type).toBe("bank");
  });

  it("starts the guided form of a comparison kept before it with the CPF and annual value it had", () => {
    expect(guidanceOf({ ...DEFAULT_INPUTS, cpf_balance: 50_000 })).toMatchObject({ cpf_mode: "manual", annual_value_auto: false });
    expect(guidanceOf(DEFAULT_INPUTS)).toMatchObject({ cpf_mode: "none", annual_value_auto: false });
    const { guidance } = housingInputs();
    expect(guidanceOf(housingInputs())).toEqual(guidance);
  });
});
