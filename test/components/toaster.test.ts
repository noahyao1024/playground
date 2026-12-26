import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ theme: undefined as string | undefined, asked: {} as Record<string, unknown> }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: page.theme }) }));
vi.mock("sonner", () => ({ Toaster: (props: Record<string, unknown>) => { page.asked = props; return null; } }));

const { Toaster } = await import("@/components/toaster");
const asked = (theme: string | undefined) => {
  page.theme = theme;
  renderToStaticMarkup(createElement(Toaster));
  return page.asked;
};

describe("the site's notices", () => {
  it("are in the page's theme, dark as the site is until it is known", () => {
    expect([asked("light").theme, asked("dark").theme, asked(undefined).theme]).toEqual(["light", "dark", "dark"]);
  });

  it("stand above the split bill's navigation on a phone", () => {
    // The navigation is 47px tall, and the phone's own bar beneath it.
    expect(asked("dark").mobileOffset).toEqual({ bottom: "calc(4rem + env(safe-area-inset-bottom))" });
  });

  it("are what the layout shows", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain('import { Toaster } from "@/components/toaster";');
    expect(layout).toContain("<Toaster />");
  });
});
