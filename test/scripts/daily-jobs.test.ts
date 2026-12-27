import { execFile, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startPostgrest, type StandIn } from "../helpers/postgrest";
import { AUDIENCE, call, isBillingDay, judgeBill, judgeDaily, judgeHousing, judgeProjects, judgeStocks, mailOf, oidcToken, quote } from "../../scripts/daily-jobs.mjs";

const exec = promisify(execFile);
const SCRIPT = resolve("scripts/daily-jobs.mjs");
const TOKEN = "header.payload.signature";

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

const alertText = "1 person(s) owe more than ¥500.\n\n  Alice: ¥700.00 across 2 charge(s), oldest 2026-08\n\nhttps://x/split-bill";
const alerted = {
  threshold: 500,
  over: [{ name: "Alice", owed: 700, charges: 2, oldest: "2026-08" }],
  mail: { subject: "Split bill: 1 over the unpaid threshold", text: alertText },
};
const quiet = { threshold: 500, over: [], mail: null };
const valued = { valued_at: "2026-09-28T06:00:00.000Z", accounts: 1, positions: 3, failed: 0, skipped: 0 };
const billed = { message: "Generated 2 charge(s)", month: "2026-10", generated: 2, skipped: [], details: [{ subscriber: "Alice", total_cny: 53 }] };
const housed = { checked: 6, refreshed: 1, points: 12012, failed: 0, failures: [] };
const followed = { state: "not due", followed: 1, read: 0, sales: 0, rents: 0, failed: 0, failures: [] };

let site: StandIn;
// Per path, the answers in turn; the last one repeats.
let replies: Record<string, Reply[]>;
let dir: string;
// The script while it runs, and the path whose call stops it.
let running: ChildProcess | undefined;
let stopAt: string | undefined;

beforeEach(async () => {
  stopAt = undefined;
  replies = {
    "/api/cron/daily": [{ status: 200, body: alerted }],
    "/api/cron/bill": [{ status: 200, body: billed }],
    "/api/cron/stocks": [{ status: 200, body: valued }],
    "/api/cron/housing": [{ status: 200, body: housed }],
    "/api/cron/projects": [{ status: 200, body: followed }],
    // GitHub's token endpoint, as the runner offers it.
    "/_oidc": [{ status: 200, body: { value: TOKEN } }],
  };
  site = await startPostgrest({}, {
    other: (req) => {
      if (req.path === stopAt) running?.kill();
      const queue = replies[req.path];
      if (!queue) return undefined;
      return queue.length > 1 ? queue.shift() : queue[0];
    },
  });
  dir = mkdtempSync(join(tmpdir(), "daily-jobs-"));
});

afterEach(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

const siteCalls = () => site.requests.filter((r) => r.path.startsWith("/api/"))
  .map((r) => `${r.path}${r.params.size ? `?${r.params}` : ""}`);
const oidcEnv = () => ({ ACTIONS_ID_TOKEN_REQUEST_URL: `${site.url}/_oidc?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-token" });

/** The script as the workflow runs it: its own process, its exit code, its log,
 *  and the files it leaves for the next step. */
async function runScript(overrides: Record<string, string | undefined> = {}, args: string[] = []) {
  const files = { summary: join(dir, "summary.md"), output: join(dir, "output.txt"), mail: join(dir, "mail.txt") };
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PLAYGROUND_URL: site.url,
    ...oidcEnv(),
    RETRY_DELAY_MS: "0",
    NOW: "2026-10-15T02:00:00Z", // mid-month: no billing
    GITHUB_STEP_SUMMARY: files.summary,
    GITHUB_OUTPUT: files.output,
    MAIL_FILE: files.mail,
    ...overrides,
  };
  // An override of undefined removes the variable, as unset in the workflow.
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name];
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  let code = 0, stdout = "";
  try {
    const run = exec(process.execPath, [SCRIPT, ...args], { env });
    running = run.child;
    ({ stdout } = await run);
  } catch (err) {
    ({ code, stdout } = err as { code: number; stdout: string });
  }
  return { code, stdout, summary: read(files.summary), output: read(files.output), mail: read(files.mail), mailFile: files.mail };
}

describe("judging the unpaid check", () => {
  it("passes with the mail to send, or none needed", () => {
    expect(judgeDaily({ status: 200, body: alerted })).toEqual({ ok: true, text: "1 over ¥500; mail to send", mail: alerted.mail });
    expect(judgeDaily({ status: 200, body: quiet })).toEqual({ ok: true, text: "nobody over ¥500; no mail needed" });
  });

  it("fails when somebody is over the line and no mail came with the report", () => {
    expect(judgeDaily({ status: 200, body: { ...alerted, mail: null } }).ok).toBe(false);
    expect(judgeDaily({ status: 200, body: { ...alerted, mail: { subject: 1 } } }).ok).toBe(false);
  });

  it("fails on a refusal, an error, or no answer, saying which", () => {
    expect(judgeDaily({ status: 401, body: { error: "Unauthorized" } }).text).toContain("refused this run");
    expect(judgeDaily({ status: 500, body: { error: "relation \"charges\" does not exist" } }))
      .toEqual({ ok: false, text: "failed: HTTP 500 -- relation \"charges\" does not exist" });
    expect(judgeDaily({ status: 0, body: { error: "fetch failed (ECONNREFUSED)" } }))
      .toEqual({ ok: false, text: "failed: no answer -- fetch failed (ECONNREFUSED)" });
  });

  it("fails on an answer it does not recognise, rather than pass it quietly", () => {
    expect(judgeDaily({ status: 200, body: {} }).ok).toBe(false);
    expect(judgeDaily({ status: 200, body: { over: "Alice", threshold: 500, mail: null } }).ok).toBe(false);
    expect(judgeDaily({ status: 307, body: {} }).ok).toBe(false);
  });

  it("never repeats a name: the log is public", () => {
    for (const body of [alerted, { ...alerted, mail: null }, { ...alerted, mail: { subject: 1 } }]) {
      expect(judgeDaily({ status: 200, body }).text).not.toContain("Alice");
    }
  });
});

describe("judging billing", () => {
  it("passes with the month and the count, and nothing about who", () => {
    expect(judgeBill({ status: 200, body: billed })).toEqual({ ok: true, text: "2026-10: 2 charge(s) generated" });
    expect(judgeBill({ status: 200, body: { ...billed, generated: 0 } }).ok).toBe(true);
  });

  it("fails when a charge was skipped for want of a rate", () => {
    const skipped = [{ subscriber: "Alice", service: "Svc", month: "2026-10", currency: "JPY" }];
    expect(judgeBill({ status: 200, body: { ...billed, skipped } }))
      .toEqual({ ok: false, text: "2026-10: 2 charge(s) generated, 1 skipped with no exchange rate" });
  });

  it("says how many were paid from wallets, never how much", () => {
    const body = { ...billed, auto_settled: { settled: 3, total: 512.34 } };
    expect(judgeBill({ status: 200, body })).toEqual({ ok: true, text: "2026-10: 2 charge(s) generated, 3 settled from wallets" });
    expect(judgeBill({ status: 200, body }).text).not.toContain("512");
  });

  it("fails when what the wallets cover could not be paid from them", () => {
    const body = { ...billed, auto_settled: { error: "function auto_settle does not exist" } };
    expect(judgeBill({ status: 200, body }))
      .toEqual({ ok: false, text: "2026-10: 2 charge(s) generated; settling from wallets failed: function auto_settle does not exist" });
    // The log is public, and a line of its own could be a command to the runner.
    const loud = { ...billed, auto_settled: { error: "no wallet for ann@example.com\n::stop-commands::x" } };
    expect(judgeBill({ status: 200, body: loud }).text).toMatch(/settling from wallets failed: no wallet for <address> ::stop-commands::x$/);
  });

  it("fails on a refusal, an error, or an answer without a count", () => {
    expect(judgeBill({ status: 401, body: {} }).text).toContain("refused this run");
    expect(judgeBill({ status: 500, body: { error: "boom" } })).toEqual({ ok: false, text: "failed: HTTP 500 -- boom" });
    expect(judgeBill({ status: 200, body: {} }).ok).toBe(false);
  });
});

describe("judging the stock prices", () => {
  it("passes every account valued and every price had, saying how many and never what", () => {
    expect(judgeStocks({ status: 200, body: { accounts: 1, positions: 7, failed: 0, skipped: 0 } })).toEqual({ ok: true, text: "1 account(s) valued, 7 price(s) fetched" });
    expect(judgeStocks({ status: 200, body: { accounts: 0, positions: 0, failed: 0, skipped: 0 } })).toEqual({ ok: true, text: "no stocks held" });
  });

  it("fails a price not had, an account not valued, and anything it does not recognise", () => {
    expect(judgeStocks({ status: 200, body: { accounts: 1, positions: 6, failed: 1, skipped: 0 } }))
      .toEqual({ ok: false, text: "1 account(s) valued, 6 price(s) fetched; 1 price(s) not had, 0 account(s) not valued" });
    expect(judgeStocks({ status: 200, body: { accounts: 0, positions: 0, failed: 0, skipped: 1 } }).ok).toBe(false);
    expect(judgeStocks({ status: 503, body: { accounts: 0, positions: 0, failed: 7, skipped: 0 } })).toEqual({ ok: false, text: "failed: HTTP 503" });
    expect(judgeStocks({ status: 401, body: {} }).text).toContain("refused this run");
    expect(judgeStocks({ status: 200, body: {} }).ok).toBe(false);
  });
});

describe("judging the housing data", () => {
  it("passes every dataset checked and every changed one read, in counts", () => {
    expect(judgeHousing({ status: 200, body: housed })).toEqual({ ok: true, text: "6 dataset(s) checked, 1 read again (12012 figure(s))" });
    expect(judgeHousing({ status: 200, body: { ...housed, refreshed: 0, points: 0 } })).toEqual({ ok: true, text: "6 dataset(s) checked, 0 read again (0 figure(s))" });
    // And what became of the page's snapshot, where the site says.
    expect(judgeHousing({ status: 200, body: { ...housed, snapshot: "built" } })).toEqual({ ok: true, text: "6 dataset(s) checked, 1 read again (12012 figure(s)), snapshot built" });
  });

  it("fails a dataset that could not be read, saying which and why on one line", () => {
    const body = { ...housed, refreshed: 0, points: 0, failed: 1, failures: [{ dataset: "d_14f63e595975691e7c24a27ae4c07c79", name: "HDB resale price index", reason: "HTTP 404\n::stop-commands::x" }] };
    expect(judgeHousing({ status: 200, body })).toEqual({
      ok: false,
      text: "6 dataset(s) checked, 0 read again (0 figure(s)); 1 could not be read -- HDB resale price index: HTTP 404 ::stop-commands::x",
    });
    // The snapshot and the shares' index have no name beside what they are called.
    expect(judgeHousing({ status: 200, body: { ...body, failures: [{ dataset: "snapshot", reason: "timed out" }] } }).text).toMatch(/ -- snapshot: timed out$/);
  });

  it("fails a refusal, data.gov.sg being down, and anything it does not recognise", () => {
    expect(judgeHousing({ status: 401, body: {} }).text).toContain("refused this run");
    expect(judgeHousing({ status: 503, body: { error: "data.gov.sg could not be reached", checked: 0, failed: 6 } }))
      .toEqual({ ok: false, text: "failed: HTTP 503 -- data.gov.sg could not be reached" });
    expect(judgeHousing({ status: 200, body: {} }).ok).toBe(false);
    expect(judgeHousing({ status: 200, body: { checked: "6", refreshed: 0 } }).ok).toBe(false);
  });
});

describe("quote", () => {
  it("keeps an error on one line, so it cannot start a workflow command", () => {
    expect(quote("bad\n::set-env name=X::1\r\nmore")).toBe("bad ::set-env name=X::1 more");
  });

  it("blanks addresses and caps the length", () => {
    expect(quote("Mail from me.name+tag@example.co.uk rejected")).toBe("Mail from <address> rejected");
    expect(quote("x".repeat(1000))).toHaveLength(300);
  });
});

describe("judgeProjects", () => {
  it("is content with nothing to read: none followed, none due, no key yet, no tables yet", () => {
    expect(judgeProjects({ status: 200, body: followed })).toEqual({ ok: true, text: "1 followed, none due" });
    expect(judgeProjects({ status: 200, body: { ...followed, state: "none followed", followed: 0 } })).toEqual({ ok: true, text: "none followed" });
    expect(judgeProjects({ status: 200, body: { ...followed, state: "no key" } })).toEqual({ ok: true, text: "1 followed, but URA_ACCESS_KEY is not set on Vercel" });
    expect(judgeProjects({ status: 200, body: { ...followed, state: "unavailable", followed: 0 } })).toEqual({ ok: true, text: "no tables for them yet" });
  });

  it("counts what was read, and fails a read that failed, on one line", () => {
    expect(judgeProjects({ status: 200, body: { ...followed, state: "read", read: 1, sales: 214, rents: 96 } }))
      .toEqual({ ok: true, text: "1 followed, 1 read (214 sale(s), 96 rental contract(s))" });
    const body = { ...followed, state: "read", failed: 2, failures: [{ source: "rents, Q3 2026", reason: "HTTP 502\n::stop-commands::x" }, { source: "x", reason: "y" }] };
    expect(judgeProjects({ status: 200, body })).toEqual({
      ok: false, text: "1 followed, 0 read (0 sale(s), 0 rental contract(s)); 2 could not be read -- rents, Q3 2026: HTTP 502 ::stop-commands::x",
    });
  });

  it("fails a refusal, a failure, and an answer without a state", () => {
    expect(judgeProjects({ status: 401, body: {} }).ok).toBe(false);
    expect(judgeProjects({ status: 500, body: { error: "Supabase not configured" } })).toEqual({ ok: false, text: "failed: HTTP 500 -- Supabase not configured" });
    expect(judgeProjects({ status: 200, body: {} })).toEqual({ ok: false, text: "unexpected answer: HTTP 200, no state" });
  });
});

describe("the day's mail", () => {
  const failed: Array<[string, string]> = [["Housing data", "failed: HTTP 504"], ["Developments", "failed: HTTP 504"]];

  it("is the alert as it came when every job did its work, and none when there is no alert either", () => {
    expect(mailOf(alerted.mail, [])).toEqual(alerted.mail);
    expect(mailOf(undefined, [])).toBeNull();
  });

  it("says which jobs failed and why, and where to look, after the alert where there is one", () => {
    const said = "Housing data: failed: HTTP 504\nDevelopments: failed: HTTP 504\n\nhttps://github.example/runs/1";
    expect(mailOf(undefined, failed, "https://github.example/runs/1"))
      .toEqual({ subject: "Daily jobs: Housing data, Developments failed", text: said });
    expect(mailOf(alerted.mail, failed, "https://github.example/runs/1"))
      .toEqual({ subject: "Split bill: 1 over the unpaid threshold; Housing data, Developments failed", text: `${alertText}\n\n${said}` });
  });
});

describe("isBillingDay", () => {
  it("is the 1st to 3rd in Singapore, whatever the date in UTC", () => {
    expect(isBillingDay(new Date("2026-09-30T15:59:59Z"))).toBe(false); // 30 Sep, 23:59 in Singapore
    expect(isBillingDay(new Date("2026-09-30T16:00:00Z"))).toBe(true); // 1 Oct
    expect(isBillingDay(new Date("2026-10-03T15:59:59Z"))).toBe(true); // 3 Oct, 23:59
    expect(isBillingDay(new Date("2026-10-03T16:00:00Z"))).toBe(false); // 4 Oct
  });
});

describe("oidcToken", () => {
  it("asks GitHub for a token for the site's audience, with the runner's own credential", async () => {
    expect(await oidcToken(oidcEnv())).toBe(TOKEN);
    const [asked] = site.requests;
    expect(asked.params.get("audience")).toBe(AUDIENCE);
    expect(asked.params.get("api-version")).toBe("2.0");
    expect(asked.headers.authorization).toBe("Bearer runner-token");
  });

  it("says what is missing when GitHub offers none, or will not give one", async () => {
    await expect(oidcToken({})).rejects.toThrow("id-token: write");
    replies["/_oidc"] = [{ status: 403, body: { message: "no" } }];
    await expect(oidcToken(oidcEnv())).rejects.toThrow("HTTP 403");
  });
});

describe("call", () => {
  const url = () => `${site.url}/api/cron/daily`;

  it("sends a fresh token each try as the bearer, and hands back the status and body", async () => {
    let minted = 0;
    const token = async () => `t${++minted}`;
    replies["/api/cron/daily"] = [{ status: 503 }, { status: 200, body: alerted }];
    expect(await call(url(), { token, delay: 0 })).toEqual({ status: 200, body: alerted });
    expect(site.requests.map((r) => r.headers.authorization)).toEqual(["Bearer t1", "Bearer t2"]);
  });

  it("tries a 5xx again, up to three times in all, and no more", async () => {
    const token = async () => TOKEN;
    replies["/api/cron/daily"] = [{ status: 500, body: { error: "still down" } }];
    expect(await call(url(), { token, delay: 0 })).toEqual({ status: 500, body: { error: "still down" } });
    expect(site.requests).toHaveLength(3);
  });

  it("does not ask again what asking again will not change", async () => {
    replies["/api/cron/daily"] = [{ status: 401, body: { error: "Unauthorized" } }];
    expect((await call(url(), { token: async () => TOKEN, delay: 0 })).status).toBe(401);
    expect(site.requests).toHaveLength(1);
  });

  it("takes a redirect as the answer, as Vercel Cron does", async () => {
    replies["/api/cron/daily"] = [{ status: 307, headers: { location: "/login" } }];
    expect((await call(url(), { token: async () => TOKEN, delay: 0 })).status).toBe(307);
    expect(siteCalls()).toEqual(["/api/cron/daily"]);
  });

  it("reports no answer as status 0, with the reason -- including a token it could not get", async () => {
    const closed = http.createServer();
    await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((done) => closed.close(() => done()));
    const down = await call(`http://127.0.0.1:${port}/api/cron/daily`, { token: async () => TOKEN, delay: 0, attempts: 2 });
    expect(down.status).toBe(0);
    expect(down.body.error).toContain("ECONNREFUSED");

    const tokenless = await call(url(), { token: () => Promise.reject(new Error("no token today")), delay: 0, attempts: 2 });
    expect(tokenless).toEqual({ status: 0, body: { error: "no token today" } });
    expect(siteCalls()).toEqual([]);
  });
});

describe("a run", () => {
  it("checks who owes and values the stocks as this run, with GitHub's token, and bills nothing mid-month", async () => {
    const { code, stdout, summary } = await runScript();
    expect(code).toBe(0);
    expect(siteCalls()).toEqual(["/api/cron/daily", "/api/cron/stocks", "/api/cron/housing", "/api/cron/projects"]);
    for (const path of ["/api/cron/daily", "/api/cron/stocks", "/api/cron/housing", "/api/cron/projects"]) {
      expect(site.requests.find((r) => r.path === path)?.headers.authorization, path).toBe(`Bearer ${TOKEN}`);
    }
    expect(stdout).toContain("Unpaid alert: 1 over ¥500; mail to send");
    expect(stdout).toContain("Stock prices: 1 account(s) valued, 3 price(s) fetched");
    expect(stdout).toContain("Housing data: 6 dataset(s) checked, 1 read again (12012 figure(s))");
    expect(summary).toContain("| Unpaid alert | ✅ 1 over ¥500; mail to send |");
    expect(summary).toContain("| Stock prices | ✅ 1 account(s) valued, 3 price(s) fetched |");
    expect(summary).toContain("| Housing data | ✅ 6 dataset(s) checked, 1 read again (12012 figure(s)) |");
    expect(stdout).toContain("Developments: 1 followed, none due");
  });

  it("fails when URA could not be read for a development, saying why without naming it", async () => {
    replies["/api/cron/projects"] = [{ status: 200, body: { ...followed, state: "read", failed: 1, failures: [{ source: "sales, file 3", reason: "HTTP 403" }] } }];
    const { code, stdout } = await runScript();
    expect(code).toBe(1);
    expect(stdout).toContain("::error title=Developments::1 followed, 0 read (0 sale(s), 0 rental contract(s)); 1 could not be read -- sales, file 3: HTTP 403");
  });

  it("fails when a housing dataset could not be read, having done the rest", async () => {
    replies["/api/cron/housing"] = [{ status: 200, body: { ...housed, refreshed: 0, failed: 1, failures: [{ dataset: "d_x", reason: "HTTP 404" }] } }];
    const { code, stdout, output } = await runScript();
    expect(code).toBe(1);
    expect(stdout).toContain("::error title=Housing data::6 dataset(s) checked, 0 read again (12012 figure(s)); 1 could not be read -- d_x: HTTP 404");
    expect(stdout).toContain("Stock prices: 1 account(s) valued");
    expect(output).toContain("mail=true");
  });

  it("fails when a price could not be had, having still checked who owes", async () => {
    replies["/api/cron/stocks"] = [{ status: 200, body: { ...valued, positions: 2, failed: 1 } }];
    const { code, stdout, output } = await runScript();
    expect(code).toBe(1);
    expect(stdout).toContain("::error title=Stock prices::1 account(s) valued, 2 price(s) fetched; 1 price(s) not had, 0 account(s) not valued");
    expect(output).toContain("mail=true");
  });

  it("leaves the mail in a file for the next step, and its subject in the outputs -- never in the log", async () => {
    const { mail, output, stdout, summary, mailFile } = await runScript();
    expect(mail).toBe(alertText);
    expect(output).toBe(`mail=true\nsubject=Split bill: 1 over the unpaid threshold\nmail_file=${mailFile}\n`);
    for (const text of [stdout, summary]) {
      expect(text).not.toContain("Alice");
      expect(text).not.toMatch(/700|53/);
    }
  });

  it("leaves a mail about what failed though nobody is over the line, with the run's address", async () => {
    replies["/api/cron/daily"] = [{ status: 200, body: quiet }];
    replies["/api/cron/housing"] = [{ status: 504 }];
    const { mail, output } = await runScript({ GITHUB_SERVER_URL: "https://github.example", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7" });
    expect(output).toContain("mail=true\nsubject=Daily jobs: Housing data failed\n");
    expect(mail).toBe("Housing data: failed: HTTP 504\n\nhttps://github.example/o/r/actions/runs/7");
  });

  it("has said how each job went before the next is asked, so a run cut short leaves a log", async () => {
    stopAt = "/api/cron/stocks";
    expect((await runScript()).stdout).toBe("Unpaid alert: 1 over ¥500; mail to send\n");
  });

  it("leaves nothing to send when nobody is over the line", async () => {
    replies["/api/cron/daily"] = [{ status: 200, body: quiet }];
    const { code, mail, output } = await runScript();
    expect(code).toBe(0);
    expect([mail, output]).toEqual(["", ""]);
  });

  it("bills first on the 1st to 3rd in Singapore, so the check counts the new month", async () => {
    const { code, stdout } = await runScript({ NOW: "2026-09-30T20:00:00Z" }); // 1 Oct, 04:00 in Singapore
    expect(code).toBe(0);
    expect(siteCalls()).toEqual(["/api/cron/bill", "/api/cron/daily", "/api/cron/stocks", "/api/cron/housing", "/api/cron/projects"]);
    expect(stdout).toContain("Billing: 2026-10: 2 charge(s) generated");
    expect(stdout).not.toContain("Alice");
  });

  it("fails when billing fails, and still checks who owes and leaves the mail", async () => {
    replies["/api/cron/bill"] = [{ status: 500, body: { error: "boom" } }];
    const { code, stdout, output } = await runScript({ NOW: "2026-10-02T02:00:00Z" });
    expect(code).toBe(1);
    expect(siteCalls()).toEqual(["/api/cron/bill", "/api/cron/bill", "/api/cron/bill", "/api/cron/daily", "/api/cron/stocks", "/api/cron/housing", "/api/cron/projects"]);
    expect(stdout).toContain("::error title=Billing::failed: HTTP 500 -- boom");
    expect(output).toContain("mail=true");
  });

  it("rides out a brief outage", async () => {
    replies["/api/cron/daily"] = [{ status: 503 }, { status: 200, body: alerted }];
    expect((await runScript()).code).toBe(0);
    expect(siteCalls()).toEqual(["/api/cron/daily", "/api/cron/daily", "/api/cron/stocks", "/api/cron/housing", "/api/cron/projects"]);
  });

  it("asks for a test mail with --test-mail", async () => {
    await runScript({}, ["--test-mail"]);
    expect(siteCalls()).toEqual(["/api/cron/daily?test=1", "/api/cron/stocks", "/api/cron/housing", "/api/cron/projects"]);
  });

  it("says so when the site refuses it", async () => {
    replies["/api/cron/daily"] = [{ status: 401, body: { error: "Unauthorized" } }];
    const { code, stdout } = await runScript();
    expect(code).toBe(1);
    expect(stdout).toContain("::error title=Unpaid alert::the site refused this run");
  });

  it("fails at once when GitHub offers it no token, calling nothing", async () => {
    const { code, stdout } = await runScript({ ACTIONS_ID_TOKEN_REQUEST_URL: undefined, ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined });
    expect(code).toBe(1);
    expect(stdout).toContain("::error title=OIDC::");
    expect(site.requests).toHaveLength(0);
  });
});
