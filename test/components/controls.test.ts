import { describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const seen = vi.hoisted(() => ({ input: null as Record<string, unknown> | null }));
vi.mock("@/components/ui/input", () => ({ Input: (props: Record<string, unknown>) => { seen.input = props; return null; } }));
// A portal has nowhere to go on the server; the popup is what is asked about.
vi.mock("@base-ui/react/dialog", async (original) => {
  const { Dialog } = await original<typeof import("@base-ui/react/dialog")>();
  const shown = ({ children }: { children: ReactNode }) => children;
  const Popup = ({ className, children }: { className: string; children: ReactNode }) => createElement("div", { className, role: "dialog" }, children);
  return { Dialog: { ...Dialog, Portal: shown, Popup, Backdrop: () => null, Close: () => null } };
});

const { Dialog, DialogContent } = await import("@/components/ui/dialog");
const { NumberInput } = await import("@/components/ui/number-input");

describe("a dialog", () => {
  it("scrolls inside itself when it is taller than the screen, as the page behind it is locked", () => {
    const html = renderToStaticMarkup(createElement(Dialog, { open: true }, createElement(DialogContent, null, "x")));
    const classes = /class="([^"]*)" role="dialog"/.exec(html)![1].split(/\s+/);
    expect(classes).toContain("overflow-y-auto");
    expect(classes.filter((c) => c.startsWith("max-h-"))).toEqual(["max-h-[calc(100dvh-2rem)]"]);
  });
});

describe("a number field", () => {
  it("is let go of when scrolled over, or the browser would step the number instead of scrolling", () => {
    renderToStaticMarkup(createElement(NumberInput, { value: 500, onValueChange: () => {} }));
    const blur = vi.fn();
    (seen.input!.onWheel as ((e: unknown) => void) | undefined)?.({ currentTarget: { blur } });
    expect(blur).toHaveBeenCalledOnce();
  });
});
