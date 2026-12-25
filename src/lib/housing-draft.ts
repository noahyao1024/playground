import { dayInSG } from "./dates";
import {
  DEFAULT_INPUTS, ESTIMATED, clampInputs, inputsFromMarket, ofKind, parseInputs,
  type Estimated, type MarketData, type PrivateMarket, type ScenarioInputs,
} from "./housing";
import { CPF_PR_RULES, newGuidance, type HousingGuidance } from "./housing-guidance";
import { leaseOf, marketForProject, type Band, type Lease, type Project } from "./housing-projects";
import { EMPTY_PROPERTY, referenceQuote, type HousingProperty } from "./housing-property";

/** A comparison while it is worked on: what a new one starts from, what else a
 *  change to it brings along, and what a home chosen on the market fills in. */

/** What is being worked on: a kept scenario, by id, or a new one. */
export type Draft = { id: string | null; name: string; inputs: ScenarioInputs };
/** A new comparison leaves every input it can to the market's live estimates. */
export const NEW_DRAFT: Draft = { id: null, name: "", inputs: { ...DEFAULT_INPUTS, auto: [...ESTIMATED], price: NaN, rent: NaN, guidance: newGuidance(dayInSG(new Date())) } };

/** The guidance of a comparison, or what one kept without any starts from: the
 *  annual value and the CPF typed into it still stand. */
export function guidanceOf(inputs: ScenarioInputs): HousingGuidance {
  return inputs.guidance ?? { ...newGuidance(dayInSG(new Date())), annual_value_auto: false, cpf_mode: inputs.cpf_balance + inputs.cpf_monthly > 0 ? "manual" : "none" };
}

/** What is not known of a home until it is said of that one. */
const HOME_UNKNOWN = { tenure: "unknown", lease_start: null, cpf_limit: null } as const;

/** A new comparison started from the one open. The buyer, the loan and the costs
 *  stay, as they are likely to be the next one's too. The home is blank -- its
 *  price, its rent, its development, its lease, the CPF limit checked for it --
 *  and the rates go back to the market's estimates, as of today. */
export function newFrom({ inputs }: Draft): Draft {
  const { cpf_rules, cpf_scheme, ...g } = guidanceOf(inputs);
  return {
    id: null,
    name: "",
    inputs: {
      ...inputs, price: NaN, rent: NaN, property: undefined, auto: [...ESTIMATED],
      guidance: {
        ...g, ...HOME_UNKNOWN, as_of: dayInSG(new Date()), annual_value_auto: true, lease_term: 99,
        cpf_rules: CPF_PR_RULES, cpf_scheme: cpf_rules === CPF_PR_RULES ? cpf_scheme : "graduated",
      },
    },
  };
}

export type NumberKey = { [K in keyof ScenarioInputs]: ScenarioInputs[K] extends number ? K : never }[keyof ScenarioInputs] & string;
export const isEstimated = (key: string): key is Estimated => (ESTIMATED as readonly string[]).includes(key);

/** An input handed to the market's estimate, or taken back from it. */
export function withAuto(inputs: ScenarioInputs, key: Estimated, on: boolean): ScenarioInputs {
  return { ...inputs, auto: ESTIMATED.filter((k) => (k === key ? on : inputs.auto.includes(k))) };
}

/** The inputs with a number typed in: the owner's own from then on. Emptied,
 *  one the market can set goes back to its estimate. */
export function withNumber(inputs: ScenarioInputs, key: NumberKey, value: number): ScenarioInputs {
  if (isEstimated(key) && Number.isNaN(value)) return withAuto(inputs, key, true);
  const out: ScenarioInputs = { ...inputs, [key]: value, auto: inputs.auto.filter((k) => k !== key) };
  const g = inputs.guidance;
  if (g && key === "annual_value") out.guidance = { ...g, annual_value_auto: false };
  // Savings typed in are to be used: a comparison that left CPF out takes it up.
  if (g?.cpf_mode === "none" && (key === "cpf_balance" || key === "cpf_monthly") && value > 0) out.guidance = { ...g, cpf_mode: "manual" };
  return out;
}

/** The inputs with some of them changed, and what goes with the change: a price
 *  or rent typed over is no longer its source's, another buyer or kind of home
 *  is confirmed again, and another kind of home has its own maintenance. */
export function withChanges(inputs: ScenarioInputs, next: Partial<ScenarioInputs>): ScenarioInputs {
  const out: ScenarioInputs = { ...(next.kind ? ofKind(inputs, next.kind) : inputs), ...next };
  if (out.property) {
    const property = { ...out.property };
    if (next.price !== undefined && next.price !== inputs.price && property.price_source?.amount !== next.price) property.price_source = null;
    if (next.rent !== undefined && next.rent !== inputs.rent && property.rent_source?.amount !== next.rent) property.rent_source = null;
    out.property = property;
  }
  if (out.guidance && (["residency", "nth", "kind"] as const).some((k) => next[k] !== undefined && next[k] !== inputs[k])) out.guidance = { ...out.guidance, confirmed: false };
  if (next.residency === "pr" && next.residency !== inputs.residency && out.guidance?.cpf_mode === "salary") out.guidance = { ...out.guidance, cpf_rules: CPF_PR_RULES, cpf_scheme: "graduated" };
  // HDB lends for HDB flats only.
  if (out.kind === "private" && out.loan_type === "hdb") out.loan_type = "bank";
  return out;
}

/** Links a followed development, on the owner's word: its market and its lease
 *  are taken, to be confirmed; prices, fees and growth typed in are kept. */
export function linkHousingProject(inputs: ScenarioInputs, project: Project): ScenarioInputs {
  return {
    ...ofKind(inputs, "private"),
    loan_type: "bank",
    market: marketForProject(project),
    property: { ...EMPTY_PROPERTY, ...inputs.property, project: project.name },
    guidance: { ...guidanceOf(inputs), confirmed: false, ...(leaseOf(project.tenure) ?? { tenure: "unknown", lease_start: null }) },
  };
}

/** What a development's size fills a comparison with: its lease too, as URA records it. */
export type ProjectChoice = { kind: "project"; name: string; label: string; market: PrivateMarket; price: number; rent: number; lease: Lease | null; band: Band; bedrooms: number | null };
export type MarketChoice = { kind: "hdb"; town: string; flatType: string } | { kind: "private"; area: string; segment: string } | ProjectChoice;

/** A comparison of a home chosen on the market. A new one, so that keeping it
 *  cannot write over the comparison that was open: the buyer, the loan and the
 *  assumptions come from that one, the price, the rent and their growth from
 *  the market. It has no price for a kind of private home, and one that was
 *  not typed yet stays blank, to be filled in. */
export function fromMarket(draft: Draft, data: { market: MarketData; projects: Project[] }, choice: MarketChoice): Draft {
  const { inputs } = draft;
  const filled: Partial<ScenarioInputs> = choice.kind === "project"
    ? { kind: "private", market: choice.market, loan_type: "bank", price: choice.price, rent: choice.rent }
    : inputsFromMarket(data.market, choice);
  const project = choice.kind === "project" ? data.projects.find((p) => p.name === choice.name) : undefined;
  let property: HousingProperty = { ...EMPTY_PROPERTY, ...inputs.property, project: null, price_source: null, rent_source: null };
  if (choice.kind === "project" && project) {
    property = { ...property, project: project.name, area: null, area_band: choice.band, bedrooms: null };
    const price = referenceQuote(property, project, "price", "p50"), rent = referenceQuote(property, project, "rent", "p50");
    property = { ...property, price_source: price, rent_source: rent };
    if (price) filled.price = price.amount;
    if (rent) filled.rent = rent.amount;
  }
  const typed = clampInputs(inputs);
  const base = project ? linkHousingProject(typed, project) : ofKind(typed, choice.kind === "hdb" ? "hdb" : "private");
  const out = parseInputs({
    ...base,
    // A development gives no annual value: one worked out from the rent stands
    // in for it only where guidance says so, and one typed from IRAS is kept.
    ...filled,
    property,
    // The growth of prices and rents is the market's: left to its estimates.
    auto: choice.kind === "project" ? inputs.auto : [...inputs.auto, "growth", "rent_growth"],
    // A development brings its lease as URA records it; anything else, none until given.
    ...(base.guidance ? { guidance: { ...base.guidance, ...HOME_UNKNOWN, as_of: dayInSG(new Date()), confirmed: false,
      ...(choice.kind === "project" ? choice.lease : null) } } : {}),
  });
  for (const key of ["price", "rent"] as const) if (filled[key] === undefined && !Number.isFinite(inputs[key])) out[key] = NaN;
  return { id: null, name: draft.id === null ? draft.name : "", inputs: out };
}
