/**
 * @vitest-environment node
 */
/**
 * use-floating-ip-actions.test.ts — unit tests for the verbatim Neutron
 * error parsing behind the Floating IPs mutations. No render, no network — the
 * fan-out + tracked toast are not covered here.
 *
 *  - neutronErrorMessage  extract the Neutron 400/404 message VERBATIM from
 *      ApiError.body (NeutronError.message, else error.message), with graceful
 *      fallbacks; never swallowed / rewritten.
 *  - fipFailedDetail      per-target release failure detail (409 → "in use",
 *      else "failed — <status> <message>").
 *
 * Expectations are transcribed from the documented contracts on each function.
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import { neutronErrorMessage, fipFailedDetail } from "./use-floating-ip-actions";

const apiError = (status: number, body?: string, message = "Request failed") =>
  new ApiError(message, status, "unknown", body);

/* ----------------------------- neutronErrorMessage ------------------------ */

describe("neutronErrorMessage — verbatim Neutron fault extraction", () => {
  it("extracts NeutronError.message verbatim from a 400 body", () => {
    const body = JSON.stringify({
      NeutronError: {
        type: "ExternalGatewayForFloatingIPNotFound",
        message: "External network ext-1 is not reachable from subnet sub-2.",
      },
    });
    expect(neutronErrorMessage(apiError(400, body))).toBe(
      "External network ext-1 is not reachable from subnet sub-2.",
    );
  });

  it("extracts error.message verbatim from a 404 body (alternate shape)", () => {
    const body = JSON.stringify({ error: { message: "Floating IP fip-9 could not be found." } });
    expect(neutronErrorMessage(apiError(404, body))).toBe(
      "Floating IP fip-9 could not be found.",
    );
  });

  it("trims surrounding whitespace from the extracted message", () => {
    const body = JSON.stringify({ NeutronError: { message: "  port already in use  " } });
    expect(neutronErrorMessage(apiError(409, body))).toBe("port already in use");
  });

  it("prefers NeutronError.message over error.message when both are present", () => {
    const body = JSON.stringify({
      NeutronError: { message: "neutron wins" },
      error: { message: "ignored" },
    });
    expect(neutronErrorMessage(apiError(400, body))).toBe("neutron wins");
  });

  it("falls back to the raw body when it is not JSON", () => {
    expect(neutronErrorMessage(apiError(502, "  upstream connect error  "))).toBe(
      "upstream connect error",
    );
  });

  it("falls back to the ApiError.message when the body has no usable message", () => {
    const body = JSON.stringify({ NeutronError: { message: "   " } });
    expect(neutronErrorMessage(apiError(400, body, "Bad Request"))).toBe("Bad Request");
  });

  it("falls back to the ApiError.message when there is no body", () => {
    expect(neutronErrorMessage(apiError(500, undefined, "Internal error"))).toBe("Internal error");
  });

  it("handles a plain Error and a non-error value", () => {
    expect(neutronErrorMessage(new Error("boom"))).toBe("boom");
    expect(neutronErrorMessage("just a string")).toBe("just a string");
  });
});

/* ------------------------------- fipFailedDetail -------------------------- */

describe("fipFailedDetail — per-target release failure detail", () => {
  it("maps a 409 to the 'in use' detail", () => {
    expect(fipFailedDetail(apiError(409))).toBe("failed — in use");
  });

  it("includes the status + verbatim Neutron message for other ApiErrors", () => {
    const body = JSON.stringify({ NeutronError: { message: "FIP is reserved." } });
    expect(fipFailedDetail(apiError(404, body))).toBe("failed — 404 FIP is reserved.");
  });

  it("renders just the status when there is no message", () => {
    expect(fipFailedDetail(apiError(500, undefined, ""))).toBe("failed — 500");
  });

  it("maps a non-ApiError to its message", () => {
    expect(fipFailedDetail(new Error("network down"))).toBe("failed — network down");
  });
});
