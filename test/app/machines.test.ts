import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MachinesPage from "@/app/machines/page";
import { withMachineBack, type Machine } from "@/lib/store";

describe("the machines page", () => {
  it("has no button inside a button, which a browser takes apart and React then finds is not what it sent", () => {
    const html = renderToStaticMarkup(createElement(MachinesPage));
    expect(html).toContain("Add Machine");
    let open = 0, deepest = 0;
    for (const [tag] of html.matchAll(/<\/?button\b/g)) deepest = Math.max(deepest, tag === "<button" ? ++open : --open);
    expect(deepest).toBe(1);
  });
});

describe("a machine deleted by mistake", () => {
  const machine = (id: string): Machine => ({ id, hostname: id, ip: "", os: "", specs: "", location: "", status: "ordered", notes: "", createdAt: "", updatedAt: "", timeline: [] });
  const [a, b, c, d] = ["a", "b", "c", "d"].map(machine);

  it("goes back where it was, among whatever is there by then, and only once", () => {
    expect(withMachineBack([a, c], b, 1)).toEqual([a, b, c]);
    expect(withMachineBack([a, c, d], b, 1)).toEqual([a, b, c, d]);
    expect(withMachineBack([], b, 1)).toEqual([b]);
    expect(withMachineBack([a, b, c], b, 0)).toEqual([a, b, c]);
  });
});
