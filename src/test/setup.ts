import { afterEach } from "vitest";

// Tests that declare `@vitest-environment node` in a docblock run without a DOM,
// and skipping jsdom is what makes them fast. Everything below reaches for
// `window`, `document` or a React renderer, so it is loaded only when a DOM is
// actually present — a static import would throw in the node environment and
// take the whole speed-up with it.
if (typeof window !== "undefined") {
  await import("@testing-library/jest-dom/vitest");
  const { cleanup, configure } = await import("@testing-library/react");
  const { MotionGlobalConfig } = await import("motion/react");

  // Dialogs animate in and out (src/components/ui/dialog.tsx), and their close
  // animation is what unmounts them. Under jsdom that animation has no frames to
  // run in, so a dialog would linger forever and every assertion that a dialog is
  // gone — or that focus came back to its trigger — would hang. `skipAnimations`
  // is motion's own switch for exactly this: animations jump straight to their end
  // state, so presence resolves synchronously and unit tests keep testing
  // behaviour rather than timing. The animation itself is verified in the browser.
  MotionGlobalConfig.skipAnimations = true;

  // `waitFor` and `findBy*` give up after one second by default. A CI runner shared with a
  // build and a linter takes longer than that to load a lazily imported module (the first
  // certificate parse loads @peculiar/x509 on demand), so the same test passes on a workstation
  // and times out there. A wait that is going to succeed returns as soon as it does; the longer
  // limit only costs time on a test that was failing anyway.
  if (process.env.CI) configure({ asyncUtilTimeout: 5000 });

  // motion reads prefers-reduced-motion through matchMedia, which jsdom does not
  // implement. Report "no preference" — the animated path is the one under test.
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }

  // jsdom has no ResizeObserver, and Radix's TooltipContent Arrow measures
  // itself with one (@radix-ui/react-use-size) — so does anything else built
  // on Radix that reads its own size. Any test that opens a Tooltip/Popover
  // (hover, focus, or a click that passes through a pointer event on the way)
  // needs this. Global, once, rather than duplicated per test file.
  if (!window.ResizeObserver) {
    class StubResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    window.ResizeObserver = StubResizeObserver;
  }

  afterEach(() => {
    cleanup();
  });
}
