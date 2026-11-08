/**
 * vnc-console-open.ts — synchronous-open flow for "Open graphical (noVNC)".
 *
 * Popup blockers only allow `window.open` calls made SYNCHRONOUSLY inside a
 * user gesture (the click handler's call stack). Minting the one-time console
 * URL first and calling `window.open(url)` inside the resulting `.then()`
 * would run in a microtask after the gesture has already ended, so the
 * browser would cancel the popup and no tab would open.
 *
 * So the flow opens a blank tab FIRST, synchronously, still inside the
 * gesture — then redirects that handle once the mint resolves. It is
 * extracted out of the ServerDetailClient closure (dependencies injected) so
 * it is unit-testable without rendering the full detail page, mirroring
 * action-gating.ts / dialog-logic.ts.
 */

/**
 * A console URL is a page the browser navigates to. `http:`/`https:` are the
 * only schemes that means anything here — `javascript:` and `data:` would
 * execute in the opened tab instead, which inherits this origin.
 *
 * Nothing shows an attacker controls what Nova returns; the check closes an
 * unchecked sink as a precaution.
 */
function isNavigableUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

export function openVncConsoleFlow(
  /** Opens the blank tab synchronously; returns null if the browser blocked it. */
  openBlank: () => Window | null,
  /** Mints the one-time console URL (the async Nova call). */
  mintUrl: () => Promise<string>,
  /**
   * The synchronous blank tab was blocked (openBlank returned null). Minting
   * still runs (a `fetch` POST needs no gesture), and the resolved URL is handed
   * here so the caller can surface a clickable-link fallback — a real
   * `<a target="_blank" rel="noopener">` the user clicks with a FRESH gesture,
   * which popup blockers never block.
   */
  onBlocked: (url: string) => void,
  /** The mint call rejected; any opened tab has already been closed. */
  onMintError: (err: unknown) => void,
): void {
  // Open the blank tab SYNCHRONOUSLY (inside the gesture) — but mint REGARDLESS:
  // minting is gesture-free, so even a blocked popup can still produce the URL
  // for the fallback link. `win` may be null (blocked); route on that at resolve.
  const win = openBlank();

  mintUrl()
    .then((url) => {
      if (!isNavigableUrl(url)) {
        if (win) win.close();
        onMintError(new Error("The console URL was not a usable http(s) address."));
        return;
      }
      if (win) {
        win.location.href = url;
      } else {
        onBlocked(url);
      }
    })
    .catch((err) => {
      if (win) win.close();
      onMintError(err);
    });
}
