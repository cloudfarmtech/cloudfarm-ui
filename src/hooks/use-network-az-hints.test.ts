/**
 * @vitest-environment node
 */
/**
 * use-network-az-hints.test.ts — unit tests for the pure create-network
 * AZ-hints logic: the `network_availability_zone` extension detector and the
 * `azSource` deriver. Repo convention (see use-create-network.test.ts /
 * use-floating-ips.test.ts): assert the pure functions directly rather than
 * standing up a renderHook + QueryClientProvider harness — the hook is a thin
 * wrapper that only feeds these functions live query state.
 */

import { describe, it, expect } from "vitest";

import { deriveAzSource, hasNetworkAzExtension } from "./use-network-az-hints";

/* ---------------------------- hasNetworkAzExtension ----------------------- */

describe("hasNetworkAzExtension", () => {
  it("is true when the network_availability_zone alias is advertised", () => {
    expect(
      hasNetworkAzExtension([
        { alias: "qos-fip" },
        { alias: "network_availability_zone" },
      ]),
    ).toBe(true);
  });

  it("is false when the alias is absent", () => {
    expect(hasNetworkAzExtension([{ alias: "qos-fip" }])).toBe(false);
  });

  it("is false for an empty or undefined extension list (no crash)", () => {
    expect(hasNetworkAzExtension([])).toBe(false);
    expect(hasNetworkAzExtension(undefined)).toBe(false);
  });
});

/* -------------------------------- deriveAzSource -------------------------- */

describe("deriveAzSource — the five create-network AZ-hints states", () => {
  it("extension absent → 'unavailable' (field hidden)", () => {
    expect(
      deriveAzSource({
        hasExtension: false,
        isError: false,
        isLoading: false,
        options: [],
      }),
    ).toBe("unavailable");
  });

  it("extension absent → 'unavailable' even if a stale list is present", () => {
    // The probe still in flight (hasExtension false) must never leak the field.
    expect(
      deriveAzSource({
        hasExtension: false,
        isError: false,
        isLoading: false,
        options: ["fra1-a"],
      }),
    ).toBe("unavailable");
  });

  it("extension present but the AZ list errors (incl. 403) → 'unavailable'", () => {
    expect(
      deriveAzSource({
        hasExtension: true,
        isError: true,
        isLoading: false,
        options: [],
      }),
    ).toBe("unavailable");
  });

  it("extension present, AZ list empty → 'unavailable'", () => {
    expect(
      deriveAzSource({
        hasExtension: true,
        isError: false,
        isLoading: false,
        options: [],
      }),
    ).toBe("unavailable");
  });

  it("extension present, AZ list still loading → 'loading'", () => {
    expect(
      deriveAzSource({
        hasExtension: true,
        isError: false,
        isLoading: true,
        options: [],
      }),
    ).toBe("loading");
  });

  it("extension present, ≥1 AZ → 'available'", () => {
    expect(
      deriveAzSource({
        hasExtension: true,
        isError: false,
        isLoading: false,
        options: ["fra1-a", "fra1-b"],
      }),
    ).toBe("available");
  });

  it("an error wins over loading (degrade before the loading check)", () => {
    expect(
      deriveAzSource({
        hasExtension: true,
        isError: true,
        isLoading: true,
        options: [],
      }),
    ).toBe("unavailable");
  });
});
