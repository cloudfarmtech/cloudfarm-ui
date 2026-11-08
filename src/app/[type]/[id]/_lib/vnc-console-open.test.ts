/**
 * @vitest-environment node
 */
/**
 * vnc-console-open.test.ts — coverage for the synchronous-open pattern behind
 * "Open graphical (noVNC)".
 *
 * `openVncConsole().then((url) => window.open(url))` would call `window.open`
 * from inside a `.then()` — a microtask that runs AFTER the user's click
 * gesture has already ended — so popup blockers cancel it and no tab opens.
 * The flow under test opens a blank tab SYNCHRONOUSLY (still inside the
 * gesture), then redirects that handle once the one-time console URL mints.
 *
 * The first test below pins that ordering: it uses a mint promise that never
 * resolves, then asserts (with no `await`) that the blank-tab opener already
 * ran. A `mint().then(() => open())` shape never calls `openBlank` because the
 * mint promise never settles, so the assertion would fail.
 */

import { describe, it, expect, vi } from "vitest";

import { openVncConsoleFlow } from "./vnc-console-open";

function fakeWindow(): Window {
  return { location: { href: "" }, close: vi.fn() } as unknown as Window;
}

describe("openVncConsoleFlow", () => {
  it("opens the blank tab synchronously, before the mint promise resolves", () => {
    const win = fakeWindow();
    const openBlank = vi.fn(() => win);
    // A pending promise that is never resolved in this test — if `openBlank`
    // only ran inside a `.then()` on this promise, it would never run at all.
    const mintUrl = vi.fn(() => new Promise<string>(() => {}));
    const onBlocked = vi.fn();
    const onMintError = vi.fn();

    openVncConsoleFlow(openBlank, mintUrl, onBlocked, onMintError);

    expect(openBlank).toHaveBeenCalledTimes(1);
    expect(mintUrl).toHaveBeenCalledTimes(1);
    expect(win.location.href).toBe("");
    expect(onBlocked).not.toHaveBeenCalled();
  });

  // When the synchronous popup is blocked (openBlank → null), minting STILL
  // runs (a gesture-free fetch) and the resolved URL is handed to onBlocked so
  // the caller can render a clickable-link fallback, which needs the minted
  // URL.
  it("still mints when the blank tab is blocked and hands the URL to onBlocked", async () => {
    const openBlank = vi.fn(() => null);
    const mintUrl = vi.fn(() => Promise.resolve("https://console.example/vnc/xyz"));
    const onBlocked = vi.fn();
    const onMintError = vi.fn();

    openVncConsoleFlow(openBlank, mintUrl, onBlocked, onMintError);
    await mintUrl.mock.results[0]!.value;
    await Promise.resolve();

    expect(mintUrl).toHaveBeenCalledTimes(1);
    expect(onBlocked).toHaveBeenCalledWith("https://console.example/vnc/xyz");
    expect(onMintError).not.toHaveBeenCalled();
  });

  it("surfaces a mint error via onMintError even when the popup was blocked", async () => {
    const openBlank = vi.fn(() => null);
    const err = new Error("mint failed");
    const mintUrl = vi.fn(() => Promise.reject(err));
    const onBlocked = vi.fn();
    const onMintError = vi.fn();

    openVncConsoleFlow(openBlank, mintUrl, onBlocked, onMintError);
    await mintUrl.mock.results[0]!.value.catch(() => {});
    await Promise.resolve();

    expect(onMintError).toHaveBeenCalledWith(err);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it("redirects the opened tab to the minted URL on resolve", async () => {
    const win = fakeWindow();
    const openBlank = vi.fn(() => win);
    const mintUrl = vi.fn(() => Promise.resolve("https://console.example/vnc/abc"));
    const onBlocked = vi.fn();
    const onMintError = vi.fn();

    openVncConsoleFlow(openBlank, mintUrl, onBlocked, onMintError);
    await mintUrl.mock.results[0]!.value;
    // flush the .then() microtask queued on the mint promise
    await Promise.resolve();

    expect(win.location.href).toBe("https://console.example/vnc/abc");
    expect(onMintError).not.toHaveBeenCalled();
  });

  it("closes the opened tab and surfaces the mint error on reject", async () => {
    const win = fakeWindow();
    const openBlank = vi.fn(() => win);
    const err = new Error("boom");
    const mintUrl = vi.fn(() => Promise.reject(err));
    const onBlocked = vi.fn();
    const onMintError = vi.fn();

    openVncConsoleFlow(openBlank, mintUrl, onBlocked, onMintError);
    await mintUrl.mock.results[0]!.value.catch(() => {});
    await Promise.resolve();

    expect(win.close).toHaveBeenCalledTimes(1);
    expect(onMintError).toHaveBeenCalledWith(err);
  });
});

describe("URL scheme", () => {
  it("navigates to an https console URL", async () => {
    const win = { location: { href: "" }, close: vi.fn() } as unknown as Window;
    const onMintError = vi.fn();
    openVncConsoleFlow(() => win, async () => "https://console.example.com/vnc_lite.html?path=x", vi.fn(), onMintError);
    await vi.waitFor(() => expect(win.location.href).toContain("console.example.com"));
    expect(onMintError).not.toHaveBeenCalled();
  });

  it("refuses a javascript: URL and closes the tab it opened", async () => {
    const win = { location: { href: "" }, close: vi.fn() } as unknown as Window;
    const onMintError = vi.fn();
    openVncConsoleFlow(() => win, async () => "javascript:alert(document.domain)", vi.fn(), onMintError);
    await vi.waitFor(() => expect(onMintError).toHaveBeenCalledTimes(1));
    expect(win.location.href).toBe("");
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it("refuses a data: URL", async () => {
    const win = { location: { href: "" }, close: vi.fn() } as unknown as Window;
    const onMintError = vi.fn();
    openVncConsoleFlow(() => win, async () => "data:text/html,<script>1</script>", vi.fn(), onMintError);
    await vi.waitFor(() => expect(onMintError).toHaveBeenCalledTimes(1));
    expect(win.location.href).toBe("");
  });

  it("refuses an unparseable URL", async () => {
    const win = { location: { href: "" }, close: vi.fn() } as unknown as Window;
    const onMintError = vi.fn();
    openVncConsoleFlow(() => win, async () => "not a url at all", vi.fn(), onMintError);
    await vi.waitFor(() => expect(onMintError).toHaveBeenCalledTimes(1));
    expect(win.location.href).toBe("");
  });

  it("does not hand a rejected scheme to the blocked-popup fallback either", async () => {
    const onBlocked = vi.fn();
    const onMintError = vi.fn();
    openVncConsoleFlow(() => null, async () => "javascript:alert(1)", onBlocked, onMintError);
    await vi.waitFor(() => expect(onMintError).toHaveBeenCalledTimes(1));
    expect(onBlocked).not.toHaveBeenCalled();
  });
});
