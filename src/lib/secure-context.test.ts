/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from "vitest";

import { isWebCryptoAvailable } from "./secure-context";

/** jsdom supplies a real `crypto.subtle`, so the insecure case has to be
 *  staged by removing it — exactly the shape a browser on a plain-HTTP LAN
 *  origin presents: `crypto` present, `subtle` absent. */
const realCrypto = globalThis.crypto;

afterEach(() => {
  Object.defineProperty(globalThis, "crypto", {
    value: realCrypto,
    configurable: true,
    writable: true,
  });
});

function setCrypto(value: unknown) {
  Object.defineProperty(globalThis, "crypto", {
    value,
    configurable: true,
    writable: true,
  });
}

describe("isWebCryptoAvailable", () => {
  it("is true in a secure context, where crypto.subtle is defined", () => {
    expect(isWebCryptoAvailable()).toBe(true);
  });

  it("is false when crypto exists but subtle does not — the insecure-origin shape", () => {
    setCrypto({ getRandomValues: () => new Uint8Array(0) });
    expect(isWebCryptoAvailable()).toBe(false);
  });

  it("is false when there is no crypto global at all", () => {
    setCrypto(undefined);
    expect(isWebCryptoAvailable()).toBe(false);
  });
});
