import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ATTEMPTS, RETRY_DELAY_MS, TIMEOUT_MS, TOKEN_TIMEOUT_MS } from "../scripts/daily-jobs.mjs";

/** Configuration belongs in Vercel. GitHub holds only what its own workflows
 *  use: the SMTP account the unpaid alert goes out through, and SUPABASE_DB_URL
 *  for Apply Migration. The Daily jobs workflow reaches the site with its OIDC
 *  token, so no site secret is copied here. A workflow reaching for anything
 *  else is configuration drifting back into a second place, where it goes stale
 *  unnoticed. */
const ALLOWED = new Set([
  "secrets.SMTP_USERNAME", "secrets.SMTP_PASSWORD", "secrets.ALERT_TO",
  "vars.SMTP_SERVER", "vars.SMTP_PORT", "vars.MAIL_FROM",
  "secrets.SUPABASE_DB_URL",
  "secrets.GITHUB_TOKEN",
]);

const workflows = readdirSync(".github/workflows").filter((f) => /\.ya?ml$/.test(f))
  .map((file) => ({ file, text: readFileSync(`.github/workflows/${file}`, "utf8") }));

describe("GitHub's share of the configuration", () => {
  it("is the SMTP account and SUPABASE_DB_URL, and nothing else", () => {
    const strays: string[] = [];
    for (const { file, text } of workflows) {
      for (const [ref] of text.matchAll(/\b(?:secrets|vars)\.[A-Za-z_][A-Za-z0-9_]*/g)) {
        if (!ALLOWED.has(ref)) strays.push(`${file}: ${ref}`);
      }
    }
    expect([...new Set(strays)]).toEqual([]);
  });
});

describe("other people's actions", () => {
  it("are named by commit, as their authors can move a tag onto code that reads our secrets", () => {
    const used = workflows.flatMap(({ text }) => [...text.matchAll(/\buses:\s*(\S+)/g)].map((m) => m[1]));
    expect(used).not.toEqual([]);
    expect(used.filter((name) => !name.startsWith("actions/") && !/@[0-9a-f]{40}$/.test(name))).toEqual([]);
  });
});

describe("a workflow's bounds", () => {
  it("are written down: what its token may do, and how long each job may run before it is stopped", () => {
    // Unsaid, the token gets the repository's default, which may be to write,
    // and a job that hangs holds its runner for six hours.
    for (const { file, text } of workflows) {
      expect(text, file).toMatch(/^permissions:\n  contents: read$/m);
      const jobs = text.slice(text.indexOf("\njobs:\n")).match(/^  [\w-]+:$/gm) ?? [];
      expect(jobs, file).not.toEqual([]);
      expect(text.match(/^    timeout-minutes: \d+$/gm), file).toHaveLength(jobs.length);
    }
  });
});

describe("the Daily jobs run's waits", () => {
  const script = readFileSync("scripts/daily-jobs.mjs", "utf8");
  const routes = [...new Set([...script.matchAll(/\$\{SITE\}\/(api\/cron\/\w+)/g)].map((m) => m[1]))];

  it("outlast the longest each route may take, so none is asked again while it is still at work", () => {
    expect(routes).toHaveLength(5);
    // Vercel's own limit on this plan, where a route sets none.
    const seconds = routes.map((r) => Number(/maxDuration = (\d+)/.exec(readFileSync(`src/app/${r}/route.ts`, "utf8"))?.[1] ?? 300));
    expect(TIMEOUT_MS).toBeGreaterThan(Math.max(...seconds) * 1000);
  });

  it("fit in the run's own limit, past which it is cancelled and sends no mail", () => {
    const each = ATTEMPTS * (TIMEOUT_MS + TOKEN_TIMEOUT_MS) + (ATTEMPTS - 1) * RETRY_DELAY_MS;
    const limit = Number(/timeout-minutes: (\d+)/.exec(workflows.find((w) => w.file === "daily-jobs.yml")!.text)![1]);
    expect(limit * 60_000).toBeGreaterThan(routes.length * each);
  });
});
