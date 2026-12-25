import { vi } from "vitest";

type Answer = { status?: number; body: unknown };

/** Stands in for Frankfurter, the source of every exchange rate: `answer` is given
 *  the day asked about, or "latest". Everything else -- the stand-in database --
 *  goes through untouched. Returns the days asked, in order.
 *
 *  Undone by vi.unstubAllGlobals(). */
export function stubFrankfurter(answer: (day: string) => Answer | Promise<Answer>): string[] {
  const asked: string[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.frankfurter.dev") return real(input, init);
    const day = url.pathname.split("/").pop()!;
    asked.push(day);
    const { status = 200, body } = await answer(day);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  return asked;
}
