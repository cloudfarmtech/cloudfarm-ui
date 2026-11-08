import * as React from "react";

/**
 * `useLayoutEffect` on the client, `useEffect` on the server.
 *
 * A layout effect is the right place to adopt browser-only state (stored table
 * widths, measured boxes) after hydration: it runs before paint, so the user
 * never sees the pre-adoption frame. React cannot run layout effects while
 * server-rendering and warns when one is scheduled there, so the server falls
 * back to `useEffect`, which React skips during SSR without complaint.
 *
 * The branch selects a *hook*, never rendered output, so both environments still
 * emit the same markup on the first render.
 */
export const useIsomorphicLayoutEffect =
  typeof document === "undefined" ? React.useEffect : React.useLayoutEffect;
