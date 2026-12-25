import { describe, expect, it, vi } from "vitest";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const opened = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/components/ui/dialog", () => {
  const nothing = () => null;
  return {
    Dialog: (props: Record<string, unknown>) => { opened.push(props); return null; },
    DialogContent: nothing, DialogHeader: nothing, DialogTitle: nothing, DialogDescription: nothing, DialogFooter: nothing,
  };
});

const { RecordDialog } = await import("@/components/finance/record-dialog");
const { AccountDialog } = await import("@/components/finance/account-dialog");
const { RsuGrantDialog } = await import("@/components/finance/rsu-grant-dialog");

describe("a form with much to fill in", () => {
  const rules = { currency: "USD", windows: { months: [3, 9], cutoff_day: 15 }, profiles: { p: { rates: [50] } }, prices: [] };
  it.each<[string, unknown, Record<string, unknown>]>([
    ["a day's balances", RecordDialog, { day: "2026-12-25", accounts: [], balances: [] }],
    ["an account", AccountDialog, { open: true, account: null, hasBalances: false, owners: [] }],
    ["a grant", RsuGrantDialog, { open: true, grant: null, account: null, rules }],
  ])("%s: is not closed, and what was typed lost, by a click beside it", (_, dialog, props) => {
    opened.length = 0;
    renderToStaticMarkup(createElement(dialog as ComponentType<Record<string, unknown>>, { ...props, onClose() {}, onSaved() {} }));
    expect(opened).toHaveLength(1);
    expect(opened[0].disablePointerDismissal).toBe(true);
  });
});
