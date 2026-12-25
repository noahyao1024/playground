import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null }), signIn: () => {} }));

const { default: HomePage } = await import("@/app/page");
const { SignInPanel } = await import("@/app/auth/signin/sign-in-panel");

// The page as it arrives, which is all there is until the scripts have come
// and run. An animation started by a script has to send its first frame, and
// the first frame of a fade is invisible: these pages came blank.
describe("what a page shows before any script has run", () => {
  const pages = {
    home: { html: () => renderToStaticMarkup(createElement(HomePage)), says: "Contact and review information" },
    "sign-in": { html: () => renderToStaticMarkup(createElement(SignInPanel, { callbackUrl: "/split-bill" })), says: "Continue with Google" },
  };
  it.each(Object.entries(pages))("%s: nothing on it waits to be made visible", (_, page) => {
    const html = page.html();
    expect(html).toContain(page.says);
    expect(html.match(/style="[^"]*opacity:\s*0[^"]*"/g)).toBeNull();
  });
});
