import { readFileSync } from "node:fs";
import tailwind from "@tailwindcss/postcss";
import postcss, { type Rule } from "postcss";
import { beforeAll, describe, expect, it } from "vitest";

/** src/app/globals.css as the build compiles it, with the classes the source uses. */
const CSS = "src/app/globals.css";
let selectors: string[];
beforeAll(async () => {
  const { root } = await postcss([tailwind({ base: process.cwd(), optimize: false })]).process(readFileSync(CSS, "utf8"), { from: CSS });
  selectors = [];
  root.walkRules((rule: Rule) => { selectors.push(rule.selector); });
});

describe("the states components are styled by", () => {
  // What marks each in the page. Tailwind takes a state nobody defined for a bare
  // attribute, says nothing, and the class then never matches.
  it.each([
    ["open", ['[data-state="open"]', "[data-open]"]],
    ["closed", ['[data-state="closed"]', "[data-closed]"]],
    ["checked", ['[data-state="checked"]', "[data-checked]"]],
    ["unchecked", ['[data-state="unchecked"]', "[data-unchecked]"]],
    ["disabled", ['[data-disabled="true"]', "[data-disabled]"]],
    ["active", ['[data-state="active"]', "[data-active]"]],
    ["horizontal", ['[data-orientation="horizontal"]']],
    ["vertical", ['[data-orientation="vertical"]']],
  ])("data-%s: is matched however a component marks it", (state, marks) => {
    const styled = selectors.filter((s) => s.includes(`data-${state}\\:`) || s.includes(`data-${state}\\/`));
    expect(styled.length).toBeGreaterThan(0);
    for (const selector of styled) for (const mark of marks) expect(selector).toContain(mark);
  });
});
