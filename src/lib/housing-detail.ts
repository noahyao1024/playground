import type { MarketData } from "./housing";
import type { analyseHousing } from "./housing-analysis";
import type { Project } from "./housing-projects";

/** How much of a housing answer to send. In full they run from 130,000 characters
 *  to 300,000, and an AI client shows its model less than that: Claude Code puts a
 *  tool's answer past 50,000 characters in a file, Codex cuts it to a budget. */
export const DETAILS = ["full", "summary"] as const;
export type Detail = (typeof DETAILS)[number];
export const isDetail = (value: unknown): value is Detail => DETAILS.includes(value as Detail);
export const NOT_A_DETAIL = "detail must be full or summary";

/** What a summary cut, by path, so that a list it emptied is not read as no data. */
export type Omitted = { last_year_only: string[]; left_out: string[] };

/** The analysis in the same shape: each yearly table's last year, which is the
 *  comparison's own horizon, and the charts named without their rows. */
export function analysisSummary<T extends ReturnType<typeof analyseHousing>>(analysis: T): T & { omitted: Omitted } {
  const last = <R,>(rows: R[]) => rows.slice(-1);
  const c = analysis.comparison;
  return {
    omitted: {
      last_year_only: c ? [
        "comparison.projection.years", "comparison.projection.monthly", "comparison.breakdown",
        ...(c.simulation ? ["comparison.simulation.years"] : []),
      ] : [],
      left_out: ["projects[].by_quarter", "charts[].rows", "market_charts"],
    },
    ...analysis,
    comparison: c && {
      ...c,
      projection: { ...c.projection, years: last(c.projection.years), monthly: last(c.projection.monthly) },
      breakdown: last(c.breakdown),
      simulation: c.simulation && { ...c.simulation, years: last(c.simulation.years) },
    },
    projects: analysis.projects.map((p) => ({ ...p, by_quarter: [] })),
    charts: analysis.charts.map((chart) => ({ ...chart, rows: [] })),
    market_charts: [],
  };
}

/** The saved data without its figures: the scenarios whole, and which
 *  developments are followed and when each was read. */
export function dataSummary<T extends { market: MarketData; projects: Project[] }>(data: T): T & { omitted: Omitted } {
  return {
    omitted: { last_year_only: [], left_out: ["market.series", "projects[].sales", "projects[].rents"] },
    ...data,
    market: { ...data.market, series: [] },
    projects: data.projects.map((p) => ({ ...p, sales: [], rents: [] })),
  };
}
