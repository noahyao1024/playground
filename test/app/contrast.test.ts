import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// WCAG asks 4.5 to 1 of small text. Colours are read where they are written: the site's
// own in globals.css, Tailwind's in the theme it ships.
const css = readFileSync("src/app/globals.css", "utf8");
const tailwind = readFileSync("node_modules/tailwindcss/theme.css", "utf8");

type RGB = [number, number, number];
/** oklch to linear sRGB. */
function linear(oklch: string): RGB {
  const [l, c, h] = oklch.replace("%", "e-2").split(/\s+/).map(Number);
  const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  const x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ].map((v) => Math.min(1, Math.max(0, v))) as RGB;
}
const own = (theme: ":root" | ".dark", name: string) =>
  linear(new RegExp(`\\${theme} \\{[^}]*--${name}: oklch\\(([^)]+)\\)`).exec(css)![1]);
const hue = (name: string) => linear(new RegExp(`--color-${name}: oklch\\(([^)]+)\\)`).exec(tailwind)![1]);
const luminance = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function contrast(a: RGB, b: RGB) {
  const [light, dark] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (light + 0.05) / (dark + 0.05);
}

describe("small text can be read", () => {
  it.each((([":root", ".dark"] as const)).flatMap((theme) => ["card", "background", "muted"].map((on) => [theme, on] as const)))(
    "%s: secondary text on %s", (theme, on) => {
      expect(contrast(own(theme, "muted-foreground"), own(theme, on))).toBeGreaterThanOrEqual(4.5);
    });

  it("in every coloured word of the split bill, in both themes", () => {
    const files = ["src/app/split-bill/page.tsx", ...readdirSync("src/components/split-bill").map((f) => join("src/components/split-bill", f))];
    const used = new Set(files.flatMap((f) => readFileSync(f, "utf8").match(/text-(?:emerald|amber|blue|purple)-\d+ dark:text-(?:emerald|amber|blue|purple)-\d+/g) ?? []));
    expect(used.size).toBeGreaterThan(3);
    for (const pair of used) {
      const [, light, dark] = /text-(\S+) dark:text-(\S+)/.exec(pair)!;
      expect(contrast(hue(light), own(":root", "card")), light).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hue(dark), own(".dark", "card")), dark).toBeGreaterThanOrEqual(4.5);
    }
  });
});
