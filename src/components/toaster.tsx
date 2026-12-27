"use client";

import { useTheme } from "next-themes";
import { Toaster as Notices } from "sonner";

/** The site's notices, in the theme the page is in. On a phone they stand above
 *  the split bill's navigation, which they used to cover until they went. */
export function Toaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Notices
      richColors
      position="bottom-right"
      theme={resolvedTheme === "light" ? "light" : "dark"}
      mobileOffset={{ bottom: "calc(4rem + env(safe-area-inset-bottom))" }}
    />
  );
}
